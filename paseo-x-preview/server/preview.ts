import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, open, readFile, readdir, rmdir, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import { chunk, format, preview, results, type Entry, type Rendered } from "../shared/preview.ts";
import { catalog, workspaceFile, workspaceRoot } from "./catalog.ts";
import { prepareVideo } from "./video.ts";

type Request=RpcInput<typeof preview>;
type Target={file:Entry;version:string;dir:string};

async function renderPage(runtime:string,worker:string,job:Target,input:Request):Promise<Rendered> {
  const python=(await readFile(join(worker,"python-path.txt"),"utf8")).trim();
  const args=["-B","-s","-X","utf8",join(worker,"render.py")];
  const request=JSON.stringify({path:job.file.path,cache:job.dir,
    soffice:join(runtime,"LibreOffice","SourceDir","LibreOffice","program","soffice.com"),
    page:input.page,width:input.width,kind:input.kind});
  const stdout=await new Promise<string>((resolve,reject)=>{
    const child=execFile(python,args,{cwd:worker,encoding:"utf8",timeout:110000,windowsHide:true,
      maxBuffer:3*1024*1024,env:{...process.env,PYTHONPATH:join(runtime,"python")}},
      (error,out)=>error?reject(error):resolve(out));
    child.stdin!.on("error",reject);
    child.stdin!.end(request);
  });
  return preview.output.parse(JSON.parse(stdout));
}

async function expire(cache:string) {
  const cutoff=Date.now()-24*3600000;
  for (const item of await readdir(cache,{withFileTypes:true})) {
    if(!item.isDirectory() || !/^[a-f0-9]{64}$/.test(item.name))continue;
    const dir=join(cache,item.name);
    if ((await stat(dir)).mtimeMs>=cutoff)continue;
    for (const name of ["preview.mp4","convert.lock","document.pdf"]) {
      await unlink(join(dir,name)).catch(()=>{});
    }
    await rmdir(dir).catch(()=>{});
  }
}

export function createPreviewHost(
  home=process.env.PASEO_HOME||join(homedir(),".paseo"),
  runtime=join(process.env.LOCALAPPDATA!,"PaseoSetup","Paseo-X","preview-runtime"),
) {
  const cache=join(home,"paseo-x","preview-cache");
  const jobs=new Map<string,Promise<Rendered>>();
  // Separate lanes keep long video encodes from stalling document navigation.
  const lanes={page:Promise.resolve(),video:Promise.resolve()};
  async function list({workspaceId,agentId}:RpcInput<typeof results>){
    return catalog(home,agentId,workspaceId);
  }

  async function locate({workspaceId,path}:{workspaceId:string;path:string}):Promise<Target>{
    const file=await workspaceFile(await workspaceRoot(home,workspaceId),path);
    const version=createHash("sha256").update(JSON.stringify(file)).digest("hex");
    return {file,version,dir:join(cache,version)};
  }

  async function run(job:Target,input:Request):Promise<Rendered>{
    const {file,dir,version}=job;
    await mkdir(dir,{recursive:true});
    if(input.kind==="video"){
      const {mime,size}=await prepareVideo(file.path,dir,runtime);
      return {mime,size,version,pages:1};
    }
    const config=JSON.parse((await readFile(join(home,"config.json"),"utf8")).replace(/^\uFEFF/,""));
    const worker=join(config.plugins["paseo-x-preview"].path,"worker");
    return renderPage(runtime,worker,job,input);
  }

  async function render(input:Request):Promise<Rendered>{
    let job:Target;
    try {job=await locate(input);}catch{return {pages:0,error:"无法读取文件，请检查工作区与原文件。"};}
    const media=format(job.file.path);
    if(media==="other" || (media==="video")!==(input.kind==="video"))
      return {pages:0,error:"该格式请使用系统应用打开。"};
    const id=[job.version,input.kind,input.page,input.width].join("/");
    let work=jobs.get(id);
    if(!work){
      const lane=input.kind==="video"?"video":"page";
      work=lanes[lane].then(()=>run(job,input)).catch(()=>({
        pages:0,error:lane==="video"?"暂时无法播放，请检查视频编码和主机组件。":"未能生成预览，请检查主机组件。"
      }));
      lanes[lane]=work.then(()=>{});
      jobs.set(id,work);
      void work.then(()=>setTimeout(()=>{if(jobs.get(id)===work)jobs.delete(id);},15000).unref());
    }
    // Return before the host RPC timeout. Polling the same version joins this job.
    return new Promise(resolve=>{
      let waiting=true;
      const timer=setTimeout(()=>{waiting=false;resolve({pages:0,pending:true});},2200);
      work.then(value=>{
        clearTimeout(timer);
        if(waiting && value.error && jobs.get(id)===work)jobs.delete(id);
        resolve(value);
      });
    });
  }
  async function read(input:RpcInput<typeof chunk>){
    const {file,version,dir}=await locate(input);
    if((input.modified!==undefined && input.modified!==file.modified) ||
       (input.version!==undefined && (input.version!==version || format(file.path)!=="video")))
      throw Error("文件已变化，请重新打开");
    const handle=await open(input.version?join(dir,"preview.mp4"):file.path,"r");
    try{
      const buf=Buffer.alloc(input.length);
      const {bytesRead}=await handle.read(buf,0,buf.length,input.offset);
      return buf.subarray(0,bytesRead).toString("base64");
    }finally{await handle.close();}
  }
  const clean=()=>expire(cache).catch(()=>{});
  void clean();
  const timer=setInterval(clean,6*3600000);
  timer.unref();
  return {list,render,read,close:()=>{clearInterval(timer);jobs.clear();}};
}
