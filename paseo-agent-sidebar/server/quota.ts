import {homedir} from "node:os";
import {createHash,randomUUID} from "node:crypto";
import {join,basename,isAbsolute} from "node:path";
import {existsSync,readFileSync,writeFileSync,renameSync} from "node:fs";
import {execCommand,type PluginServerContext} from "@getpaseo/plugin/server";
import {createHostClient} from "@getpaseo/client/node";
import {z} from "zod";
import {quotaView,exchange,reply,reading,type Reading,type Service} from "../shared/quota";
import {needsAgy,isAgy,merge,accepts,selectRows,coordinator} from "./quota-merge";
import {hosts,localEndpoint,selfId,endpoint,type Peer} from "./hosts";

const profile=join(homedir(),".gemini","antigravity");
const dir=join(process.env.PASEO_HOME || join(homedir(),".paseo"));
const official=join(profile,"quota-official.json");
const shared=join(dir,"quota-x2.json");
const own=join(dir,"quota-local.json");
const file=(p:string)=>existsSync(p)?JSON.parse(readFileSync(p,"utf8").replace(/^\uFEFF/,"")):null;
function save(path:string,body:unknown){
  const tmp=path+"."+randomUUID()+".tmp";
  writeFileSync(tmp,JSON.stringify(body));renameSync(tmp,path);
}
function key(kind:string,value?:string){
  return value?createHash("sha256").update(kind+":"+value.trim().toLowerCase()).digest("hex"):"";
}
function identity(){
  const name=file(join(process.env.APPDATA!,"Antigravity","app_storage.json"))?.["agy.onboarding.lastLoginUsername"];
  const id=file(join(process.env.CODEX_HOME||join(homedir(),".codex"),"auth.json"))?.tokens?.account_id;
  return {agy:key("agy",name),codex:key("codex",id),id};
}
type Login=ReturnType<typeof identity>;
type Snapshot={agy:string;codex:string;rows:Reading[]};
const rowsFor=(s:Snapshot|null,k:Login)=>s?.rows.filter(r=>isAgy(r.id)?accepts(k.agy,s.agy):accepts(k.codex,s.codex))??[];
function local(k:Login){
  const host=hosts().label;
  const a=file(official);
  const rows:Reading[]=[];
  if(accepts(k.agy,a?.account)){
    for(const w of a.windows){
      const row=reading.safeParse({id:w.id,pct:w.remainingPct,host,source:"官方",at:Date.parse(a.fetchedAt),reset:w.resetsAt?Date.parse(w.resetsAt):null});
      if(row.success && isAgy(row.data.id)) rows.push(row.data);
    }
    const cached=file(join(profile,"quota-latest.json"));
    if(accepts(k.agy,cached?.account))for(const [id,w] of Object.entries<any>(cached.windows)){
      if(w.source!=="local-models" || !rows.some(r=>r.id===id && r.reset===Date.parse(w.resetsAt)))continue;
      const item=reading.safeParse({id,pct:w.remainingPct,host,source:"本机采样",at:Date.parse(w.observedAt),reset:Date.parse(w.resetsAt)});
      if(item.success)rows.push(item.data);
    }
  }
  const saved=file(own);
  const cached=saved?rowsFor(saved,k):rowsFor(file(shared),k).filter(r=>r.host===host);
  return merge([...rows,...cached.map(r=>({...r,host}))],Date.now());
}

type LoginKey=Pick<Login,"agy"|"codex">;
const unchanged=(a:LoginKey,b:LoginKey)=>a.agy===b.agy && a.codex===b.codex;
const snapshots=new Map<string,Snapshot>();
let notice="";
let offline=0;
let lastAttempt=0;
let lastAccount="";
function claimRefresh(account:string){
  if(lastAccount===account && Date.now()-lastAttempt<60000)return false;
  lastAttempt=Date.now();
  lastAccount=account;
  return true;
}

// Only pull local readings. A peer can never push into another host's cache or relay a third host.
async function pull(peer:Peer,k:Login,claim=false){
  const c=createHostClient(endpoint(peer),{clientType:"cli",clientId:randomUUID(),connectTimeoutMs:6000,reconnect:{enabled:false}});
  try{
    await c.connect();
    if(c.getLastServerInfoMessage()?.serverId!==peer.id)throw Error("主机不匹配");
    const input={sender:selfId(),agy:k.agy,codex:k.codex,claim};
    const result=reply.parse(await c.invokePluginRpc("paseo-agent-sidebar",exchange.name,input));
    const rows=selectRows(result.rows,result).map(r=>({...r,host:peer.label}));
    snapshots.set(peer.id,{agy:k.agy,codex:k.codex,rows});
    return result;
  }catch{
    return undefined;
  }finally{await c.close().catch(()=>{});}
}

function combined(k:Login){
  const peers=hosts().peers.filter(p=>p.share);
  for(const id of snapshots.keys())if(!peers.some(p=>p.id===id))snapshots.delete(id);
  const remote=peers.flatMap(p=>rowsFor(snapshots.get(p.id)??null,k).map(r=>({...r,host:p.label})));
  return merge([...local(k),...remote],Date.now());
}
const quota=z.object({status:z.literal("SUCCESS"),command:z.object({name:z.literal("usage"),data:z.object({
  groups:z.array(z.object({buckets:z.array(z.object({id:z.string(),
    remaining_fraction:z.number().min(0).max(1).nullish(),reset_time:z.string().nullish(),disabled:z.boolean().optional()}))}))
})})});
async function refreshAgy(k:Login){
  if(!k.agy)throw Error("未确认登录");
  const agent=file(join(dir,"config.json")).agents?.providers?.agydesktop;
  const exe=agent?.env?.AGY_APP_EXE||join(process.env.LOCALAPPDATA!,"agy","bin","agy.exe");
  if(!agent||agent.enabled===false||!isAbsolute(exe)||basename(exe).toLowerCase()!=="agy.exe")throw Error("无可用客户端");
  const {stdout}=await execCommand(exe,["usage","--json"],{env:{...process.env,ANTIGRAVITY_HOME:profile},timeout:25000,maxBuffer:1024*1024});
  const data=quota.parse(JSON.parse(stdout)).command.data;
  const windows=data.groups.flatMap(g=>g.buckets.flatMap(b=>b.disabled||b.remaining_fraction==null||!isAgy(b.id)?[]:
    [{id:b.id,remainingPct:+(100*b.remaining_fraction).toFixed(2),resetsAt:b.reset_time&&Date.parse(b.reset_time)>0?b.reset_time:null}]));
  if(!windows.length||identity().agy!==k.agy)throw Error("登录已变更");
  save(official,{account:k.agy,fetchedAt:new Date().toISOString(),windows});
}
async function codex(k:Login,force:boolean){ const host=hosts().label;
  const c=createHostClient(localEndpoint(),{clientType:"cli",clientId:randomUUID(),connectTimeoutMs:3500,reconnect:{enabled:false}});
  const id="codex:"+k.id;
  try{
    await c.connect();
    if(c.getLastServerInfoMessage()?.serverId!==selfId())throw Error("本地主机不匹配");
    const {reports}=await c.listUsageReports({reportIds:[id],forceRefresh:force});
    const entry=reports.find(x=>x.id===id && x.sourceId==="codex");
    if(!entry||entry.report.status!=="available"||identity().codex!==k.codex)throw Error("Codex 无有效记录");
    const at=Date.parse(entry.report.observedAt||entry.fetchedAt);
    return entry.report.windows.flatMap(w=>{
      if(!["weekly","five_hour"].includes(w.id))return [];
      return [reading.parse({id:w.id,pct:w.remainingPct??(100-w.usedPct!),host,source:"Codex",at,reset:w.resetsAt?Date.parse(w.resetsAt):null})];
    });
  }finally{await c.close()}
}
let busy:Promise<void>|undefined;
async function sync(action:"read"|"wake"|"open"|"agy"|"codex"){
  const k=identity();
  const manual=action==="agy"||action==="codex";
  if(action!=="read")notice="";
  let extra:Reading[]=[];
  const peers=hosts().peers.filter(p=>p.share);
  const results=await Promise.all(peers.map(p=>pull(p,k)));
  if(!unchanged(k,identity()))return;
  offline=results.filter(r=>!r).length;
  const current=combined(k);
  if((action==="wake"||action==="open") && k.agy && needsAgy(current)){
    const elected=coordinator(selfId(),peers.filter((_,i)=>results[i]?.agy).map(p=>p.id));
    const leader=peers.find(p=>p.id===elected);
    const grant=leader?await pull(leader,k,true):undefined;
    if(grant?.granted!==false && unchanged(k,identity()) && needsAgy(combined(k)) && claimRefresh(k.agy)){
      try{await refreshAgy(k)}
      catch{notice="反重力刷新失败，请点查官方重试"}
    }
  }
  const recent=current.some(r=>isAgy(r.id)===(action==="agy")&&r.source!=="本机采样"&&Date.now()-r.at<60000);
  try{
    if(manual&&recent&&(action!=="agy"||!needsAgy(current)))notice="已复用一分钟内的查询";
    else if(action==="agy")await refreshAgy(k);
    else if((action==="codex"||action==="open")&&k.codex)extra=await codex(k,action==="codex");
  }catch{notice=action==="agy"?"官方查询失败，保留有效快照":"Codex 暂无新读数，保留有效快照"}
  const live=identity();
  if(k.agy!==live.agy||k.codex!==live.codex)throw Error("登录已变更，请重新打开");
  save(own,{agy:k.agy,codex:k.codex,rows:merge([...local(k),...extra],Date.now())});
  save(shared,{agy:k.agy,codex:k.codex,rows:combined(k)});
}
function run(action:"read"|"wake"|"open"|"agy"|"codex"){
  if(busy)return busy;
  busy=sync(action).finally(()=>{busy=undefined});
  return busy;
}
export function registerQuota(server:PluginServerContext){
  const background=()=>void run("read").catch(()=>{notice="额度同步失败，稍后重试"});
  server.handle(exchange,input=>{
    if(!hosts().peers.some(p=>p.share && p.id===input.sender))throw Error("未启用对端共享");
    const k=identity();
    const match={agy:accepts(k.agy,input.agy),codex:accepts(k.codex,input.codex)};
    const granted=input.claim && match.agy ? needsAgy(combined(k)) && claimRefresh(k.agy) : undefined;
    return {...match,granted,rows:selectRows(local(k),match)};
  });
  server.handle(quotaView,async({action})=>{
    if(action!=="read"){
      while(busy)await busy;
      await run(action);
    }
    const k=identity();
    const message=offline?"部分主机未连接，显示可用快照":"";
    return {host:hosts().label,peer:!offline,notice:notice||message,rows:combined(k)};
  });
  const first=setTimeout(background,2000),timer=setInterval(background,30000);
  return ()=>{clearTimeout(first);clearInterval(timer);snapshots.clear()};
}
