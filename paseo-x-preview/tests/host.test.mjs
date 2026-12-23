import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createPreviewHost } from "../server/preview.ts";
import { chunk, preview, results } from "../shared/preview.ts";

const runtime = process.env.PASEO_TEST_PREVIEW_RUNTIME;

function fixture(t, components) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(),"paseo-preview-host-")));
  const root=join(home,"工作区 A"), sibling=join(home,"工作区 B"), plugin=join(home,"plugin");
  const worker=join(plugin,"worker"), agentId=randomUUID(), workspaceId="wks_0011223344556677";
  const ids={agentId,workspaceId};
  const cache=join(home,"paseo-x","preview-cache");
  const agents=join(home,"agents","project");
  for (const dir of [root,sibling,worker,agents,join(home,"projects")]) mkdirSync(dir,{recursive:true});
  const json=(path,item)=>writeFileSync(path,JSON.stringify(item));
  json(join(home,"config.json"),{plugins:{"paseo-x-preview":{path:plugin}}});
  json(join(home,"projects/workspaces.v2.json"),[
    {workspaceId,cwd:root},{workspaceId:"other",cwd:sibling},{workspaceId:"sameFolder",cwd:root},
  ]);
  json(join(agents,agentId+".json"),{id:agentId,workspaceId,cwd:root});
  const db=new DatabaseSync(join(home,"paseo.db"));
  try {
    db.exec("CREATE TABLE timeline_scopes(id,agent_id,subagent_id);"+
      "CREATE TABLE timeline_rows(scope_id,seq_start,item_type,retired_by,row);"+
      "CREATE TABLE timeline_text(scope_id,seq_start,seq,text_json);");
    db.prepare("INSERT INTO timeline_scopes VALUES (1,?,NULL)").run(agentId);
    db.prepare("INSERT INTO timeline_rows VALUES (1,1,'assistant_message',NULL,?)")
      .run(JSON.stringify({item:{type:"assistant_message",text:""}}));
    db.prepare("INSERT INTO timeline_text VALUES (1,1,1,?)").run(JSON.stringify("[交付](交付%20包.zip)"));
  } finally { db.close(); }
  const host=createPreviewHost(home,components ?? join(home,"missing-runtime"));
  t.after(()=>{host.close();rmSync(home,{recursive:true,force:true});});
  function file(name,bytes="fixture") {
    const path=join(root,name);
    writeFileSync(path,bytes);
    return {workspaceId,path};
  }
  async function render(file, options={}) {
    const request=preview.input.parse({...file,kind:"page",page:1,width:300,...options});
    for (let i=0;i<10;i++) {
      const response=preview.output.parse(await host.render(request));
      if (!response.pending) return response;
    }
    assert.fail("isolated preview did not complete");
  }
  async function read(file,offset,length,version) {
    const raw=await host.read(chunk.input.parse({...file,offset,length,version}));
    return Buffer.from(chunk.output.parse(raw),"base64");
  }
  return {root,home,sibling,worker,ids,host,cache,file,render,read};
}

test("results stay on the requested workspace and support bounded, exact byte ranges",async t=>{
  const {host,root,ids,file,read}=fixture(t);
  const bytes=Buffer.alloc(524301);
  for (let i=0;i<bytes.length;i++) bytes[i]=i%251;
  const target=file("交付 包.zip",bytes);
  file("another.zip");
  const result=results.output.parse(await host.list(results.input.parse(ids)));
  assert.equal(result.root,root);
  assert.deepEqual(result.files.map(f=>f.path),[target.path]);
  await assert.rejects(host.list({...ids,workspaceId:"other"}));
  await assert.rejects(host.list({...ids,workspaceId:"sameFolder"}));
  assert.deepEqual(await read(target,0,524288),bytes.subarray(0,524288));
  assert.deepEqual(await read(target,524288,50),bytes.subarray(524288));
  assert.equal((await read(target,bytes.length,50)).length,0);
  for (const [offset,length] of [[-1,1],[0,0],[0,524289],[0,1.5]]) await assert.rejects(read(target,offset,length));
});

test("a download cannot mix chunks after the source is modified",async t=>{
  const {host,ids,file,read}=fixture(t);
  const source=file("交付 包.zip","original");
  const {files:[entry]}=await host.list(ids);
  const target={...source,modified:entry.modified};
  assert.equal((await read(target,0,4)).toString(),"orig");
  file("交付 包.zip","replaced");
  const updated=new Date(entry.modified+10000);
  utimesSync(source.path,updated,updated);
  await assert.rejects(read(target,4,4),/文件已变化/);
  assert.equal((await read(source,4,4)).toString(),"aced");
});

test("read and render both reject other workspaces, missing files and non-file paths",async t=>{
  const {ids,sibling,file,read,render}=fixture(t);
  const external=join(sibling,"hidden.pdf");
  writeFileSync(external,"other workspace");
  for (const path of [external,"../工作区 B/hidden.pdf","missing.pdf","."]) {
    await assert.rejects(read({...ids,path},0,50));
    const response=await render({...ids,path});
    assert.equal(response.pages,0);
    assert.ok(response.error && !response.error.includes(sibling));
  }
  await assert.rejects(read({...file("valid.pdf"),workspaceId:"unknown"},0,10));
});

test("unsupported types, incorrect media requests and missing runtimes do not claim a preview",async t=>{
  const {home,file,render}=fixture(t);
  for (const [name,kind] of [["archive.zip","page"],["wrong.mp4","thumb"],["wrong.pdf","video"],
      ["missing-codec.mp4","video"],["missing-worker.pptx","page"]]) {
    const response=await render(file(name),{kind});
    assert.equal(response.pages,0);
    assert.ok(response.error && !response.error.includes(home));
    assert.equal(response.image,undefined);
    assert.equal(response.version,undefined);
  }
});

test("cached video bytes require a current version and never replace the original download",async t=>{
  const {cache,file,render,read}=fixture(t);
  const source=file("movie.mp4","original");
  assert.ok((await render(source,{kind:"video"})).error);
  const [version]=readdirSync(cache);
  assert.match(version,/^[a-f0-9]{64}$/);
  writeFileSync(join(cache,version,"preview.mp4"),"transcoded");
  const ready=await render(source,{kind:"video",width:480});
  assert.equal(ready.version,version);
  assert.equal(ready.mime,"video/mp4");
  assert.equal(ready.size,10);
  assert.equal((await read(source,0,20)).toString(),"original");
  assert.equal((await read(source,2,5,version)).toString(),"ansco");
  await assert.rejects(read(source,0,10,"unrelated"));
  file("movie.mp4","replacement content");
  await assert.rejects(read(source,0,10,version));
  assert.equal((await read(source,0,20)).toString(),"replacement content");
});

test("real host renders a PNG thumbnail and two distinct PDF pages",{skip:!runtime},async t=>{
  const {file,worker,render}=fixture(t,runtime);
  const python=process.env.PASEO_TEST_PYTHON || "python";
  const png=file("缩略 图.png"), pdf=file("横排 竖排.pdf");
  copyFileSync(new URL("../worker/render.py",import.meta.url),join(worker,"render.py"));
  writeFileSync(join(worker,"python-path.txt"),python);
  execFileSync(python,["-B","-s","-X","utf8","-c",[
    "from PIL import Image","import sys","a=Image.new('RGB',(240,120),'red')",
    "b=Image.new('RGB',(120,240),'blue')","a.save(sys.argv[1])",
    "a.save(sys.argv[2],save_all=True,append_images=[b])",
  ].join("\n"),png.path,pdf.path],{windowsHide:true,env:{...process.env,PYTHONPATH:join(runtime,"python")}});
  const thumb=await render(png,{kind:"thumb",width:120});
  assert.deepEqual([thumb.pages,thumb.width,thumb.height],[1,120,60]);
  assert.match(thumb.image,/^data:image\/png;base64,iVBOR/);
  const [first,second]=await Promise.all([render(pdf),render(pdf,{page:2})]);
  assert.deepEqual([first.pages,second.pages],[2,2]);
  assert.ok(first.width>first.height && second.width<second.height);
  assert.notEqual(first.image,second.image);
  assert.ok((await render(pdf,{page:3})).error);
  const broken=file("invalid.pdf","no PDF");
  assert.ok((await render(broken)).error);
});

test("real video preparation yields a separate MP4 and rejects invalid input",{skip:!runtime},async t=>{
  const {file,render,read}=fixture(t,runtime);
  const ffmpeg=join(runtime,"python/imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v7.1.exe");
  const clip=file("片段.avi");
  execFileSync(ffmpeg,["-nostdin","-loglevel","error","-f","lavfi","-i","color=red:s=128x72:d=1",
    "-threads","1","-c:v","mpeg4","-y",clip.path],{windowsHide:true,timeout:15000});
  const result=await render(clip,{kind:"video"});
  assert.ok(result.size>0 && result.version,result.error);
  assert.equal((await read(clip,0,4)).toString(),"RIFF");
  assert.equal((await read(clip,4,4,result.version)).toString(),"ftyp");
  assert.ok((await render(file("broken.mp4","not a clip"),{kind:"video"})).error);
});
