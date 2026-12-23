import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { catalog, workspaceFile, workspaceRoot } from "../server/catalog.ts";

function fixture(t) {
  const temp=mkdtempSync(join(tmpdir(),"paseo preview-"));
  const home=realpathSync.native(temp);
  const root=join(home,"本地 项目");
  const workspaceId="wks_0011223344556677", agentId=randomUUID(), other=randomUUID();
  const agentDir=join(home,"agents","test");
  mkdirSync(agentDir,{recursive:true});
  mkdirSync(join(home,"projects"));
  mkdirSync(join(root,"输出"),{recursive:true});
  const record={workspaceId,cwd:root};
  const registry=join(home,"projects","workspaces.v2.json");
  const agentFile=join(agentDir,agentId+".json");
  writeFileSync(registry,JSON.stringify([record]));
  writeFileSync(agentFile,JSON.stringify({...record,id:agentId}));
  const db=new DatabaseSync(join(home,"paseo.db"));
  t.after(()=>{db.close();rmSync(home,{recursive:true,force:true});});
  db.exec(`
    CREATE TABLE timeline_scopes(id INTEGER PRIMARY KEY,agent_id TEXT,subagent_id TEXT);
    CREATE TABLE timeline_rows(scope_id INTEGER,seq_start INTEGER,item_type TEXT,row TEXT,retired_by INTEGER);
    CREATE TABLE timeline_text(scope_id INTEGER,seq_start INTEGER,seq INTEGER,text_json TEXT);`);
  const scope=db.prepare("INSERT INTO timeline_scopes VALUES (?,?,?)");
  scope.run(1,agentId,null);
  scope.run(2,other,null);
  scope.run(3,agentId,"child");
  let seq=0;
  function add(item,{scope=1,retired=null,chunks=[]}={}) {
    db.prepare("INSERT INTO timeline_rows VALUES (?,?,?,?,?)")
      .run(scope,++seq,item.type,JSON.stringify({item}),retired);
    for (let i=chunks.length-1;i>=0;--i) {
      db.prepare("INSERT INTO timeline_text VALUES (?,?,?,?)").run(scope,seq,i,JSON.stringify(chunks[i]));
    }
  }
  function file(name) {
    const path=join(root,name);
    writeFileSync(path,"fixture");
    return path;
  }
  return {home,temp,root,workspaceId,agentId,record,registry,agentFile,file,add,
    names:async()=>(await catalog(home,agentId)).files.map(f=>f.name).sort()};
}

test("reassembles streamed assistant rows, escaped URLs, Windows paths and duplicate inline images",async t=>{
  const {file,add,names,root,home,agentId}=fixture(t);
  const slide=file("输出/汇报 (第一版).pptx"), image=file("输出/生成 图.png"), table=file("输出/财务 表.xlsx");
  const archive=file("输出/完整 交付.zip");
  file("输出/备忘.docx");
  file("输出/样例 (一).pdf");
  add({type:"assistant_message",text:""},{
    chunks:["[方案](<"+slide.replaceAll("\\","/")+">) ![图](",""+pathToFileURL(image)+")",
      "\n[副本](./输出/生成%20图.png)\n表格："+table+"\n",
      "\x60"+archive+"\x60\n[说明](输出/备忘.docx#L4)\n[预览](输出/样例 (一).pdf)"]});
  assert.deepEqual(await names(),["汇报 (第一版).pptx","生成 图.png","财务 表.xlsx","完整 交付.zip","备忘.docx","样例 (一).pdf"].sort());
  const list=await catalog(home,agentId);
  assert.equal(list.root,root);
  const entry=list.files.find(item=>item.name==="生成 图.png");
  assert.equal(entry.path,image);
  assert.equal(entry.size,7);
  assert.ok(entry.modified>0);
});

test("Windows short TEMP paths resolve to the same workspace and cannot escape it",async t=>{
  const {temp,root,file}=fixture(t);
  const expected=file("输出/图.png");
  const original=join(temp,"本地 项目","输出","图.png");
  assert.equal((await workspaceFile(root,original)).path,expected);
  writeFileSync(join(temp,"OUTSID~1.png"),"other");
  await assert.rejects(workspaceFile(root,join(temp,"OUTSID~1.png")));
});

test("only successful writes, edits and root assistant links from this live timeline are listed",async t=>{
  const {add,file,names}=fixture(t);
  for (const name of ["saved.txt","first.md","second.html","moved.zip","untouched.pdf","unrelated.xlsx","secret.pptx"]) file(name);
  for (const metadata of [{retired:8},{scope:2},{scope:3}])
    add({type:"assistant_message",text:"[x](secret.pptx)"},metadata);
  for (const type of ["user_message","reasoning","notification"])
    add({type,text:"[x](secret.pptx)"});
  for (const status of ["running","failed","canceled"])
    add({type:"tool_call",status,detail:{type:"write",filePath:"secret.pptx"}});
  add({type:"tool_call",status:"completed",detail:{type:"read",filePath:"secret.pptx"}});
  add({type:"tool_call",status:"completed",detail:{type:"shell",output:"[x](secret.pptx)"}});
  add({type:"tool_call",status:"completed",detail:{type:"write",filePath:"saved.txt"}});
  add({type:"tool_call",status:"completed",detail:{type:"edit",filePath:"first.md",unifiedDiff:
    "--- a/first.md\n+++ b/first.md\n--- a/second.html\n+++ b/second.html\nrename to moved.zip"}});
  add({type:"assistant_message",text:"[unrelated.xlsx](https://example.org/x) [gone](removed.pdf)\n[x](输出)"});
  assert.deepEqual(await names(),["first.md","moved.zip","saved.txt","second.html"]);
});

test("external references, directory junctions, traversal and NTFS streams cannot escape the workspace",async t=>{
  const {root,home,add,file,names,workspaceId}=fixture(t);
  assert.equal(await workspaceRoot(home,workspaceId),root);
  const outside=root+"-other";
  mkdirSync(outside);
  const target=join(outside,"secret.png");
  writeFileSync(target,"unrelated");
  symlinkSync(outside,join(root,"jump"),process.platform==="win32" ? "junction" : "dir");
  file("输出/secret.png");
  add({type:"assistant_message",text:[
    "[外链](https://example.org/输出/secret.png)","[外链](//example.org/输出/secret.png)",
    "[远程](file://example.org/输出/secret.png)","[越界](<"+target+">)","[越界](jump/secret.png)",
    "[越界](../本地 项目-other/secret.png)","[越界](<"+pathToFileURL(target)+">)"
  ].join("\n")});
  assert.deepEqual(await names(),[]);
  for (const path of ["jump/secret.png",target,"../paseo.db","输出","输出/secret.png:ads","//example.org/file"])
    await assert.rejects(workspaceFile(root,path));
});

test("rejects a mismatched or archived workspace and a forged agent identifier",async t=>{
  const {home,agentFile,agentId,registry,record,workspaceId}=fixture(t);
  await assert.rejects(catalog(home,"../"+agentId));
  await assert.rejects(workspaceRoot(home,"other"));
  writeFileSync(agentFile,JSON.stringify({...record,id:agentId,cwd:home}));
  await assert.rejects(catalog(home,agentId));
  writeFileSync(registry,JSON.stringify([{...record,archivedAt:"now"}]));
  await assert.rejects(workspaceRoot(home,workspaceId));
});
