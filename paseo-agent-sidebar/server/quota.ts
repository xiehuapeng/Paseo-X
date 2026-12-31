import {homedir} from "node:os";
import {createHash,randomUUID} from "node:crypto";
import {join,basename,isAbsolute} from "node:path";
import {existsSync,readFileSync,writeFileSync,renameSync} from "node:fs";
import {execCommand,type PluginServerContext} from "@getpaseo/plugin/server";
import {createHostClient} from "@getpaseo/client/node";
import {z} from "zod";
import {DatabaseSync} from "node:sqlite";
import {quotaView,exchange,reply,reading,type Reading,type Action} from "../shared/quota";
import {due,observation,RefreshGate,type Observation,type Trigger,isAgy,merge,accepts,selectRows,coordinator} from "./quota-merge";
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
type Snapshot={agy:string;codex:string;rows:Reading[];official?:Observation;failedAt?:number};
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
const gates=new Map<string,RefreshGate>();
function gate(account:string){
  if(!gates.has(account))gates.set(account,new RefreshGate());
  return gates.get(account)!;
}
function officialTime(k:Login){
  const data=file(official);
  if(!accepts(k.agy,data?.account))return;
  const at=Date.parse(data.fetchedAt);
  if(at>0 && at<=Date.now()+30000)return observation(at,data.windows.map((w:{resetsAt:string})=>Date.parse(w.resetsAt)));
}
function latest(k:Login){
  let last=officialTime(k),failed=gate(k.agy).failedAt;
  for(const peer of hosts().peers){
    const s=snapshots.get(peer.id);
    if(!peer.share||!s||!accepts(k.agy,s.agy))continue;
    if(s.official && s.official.at<=Date.now()+30000 && s.official.at>(last?.at??0))last=s.official;
    failed=Math.max(failed,s.failedAt??0);
  }
  return {last,failed:failed>(last?.at??0)};
}
function active(){
  const path=join(profile,"conversation_summaries.db");
  if(!existsSync(path))return false;
  try{
    const db=new DatabaseSync(path,{readOnly:true});
    try{
      return !!db.prepare(`SELECT 1 FROM conversation_summaries
        WHERE app_data_dir='antigravity' AND killed=0
        AND julianday(last_modified_time) BETWEEN julianday('now','-30 minutes') AND julianday('now')
        LIMIT 1`).get();
    }finally{db.close()}
  }catch{return false}
}

// Only pull local readings. A peer can never push into another host's cache or relay a third host.
async function pull(peer:Peer,k:Login,refresh?:"panel"|"agy"){
  const c=createHostClient(endpoint(peer),{clientType:"cli",clientId:randomUUID(),connectTimeoutMs:6000,reconnect:{enabled:false}});
  try{
    await c.connect();
    if(c.getLastServerInfoMessage()?.serverId!==peer.id)throw Error("主机不匹配");
    const input={sender:selfId(),agy:k.agy,codex:k.codex,claim:false,...(refresh?{refresh}:{})};
    const result=reply.parse(await c.invokePluginRpc("paseo-agent-sidebar",exchange.name,input));
    const rows=selectRows(result.rows,result).map(r=>({...r,host:peer.label}));
    snapshots.set(peer.id,{agy:k.agy,codex:k.codex,rows,official:result.official,failedAt:result.failedAt});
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
const failedNotice="反重力官方查询失败，保留有效快照，稍后自动重试";
function publish(k:Login,extra:Reading[]=[]){
  if(!unchanged(k,identity()))throw Error("登录已变更，请重新打开");
  save(own,{agy:k.agy,codex:k.codex,rows:merge([...local(k),...extra],Date.now())});
  save(shared,{agy:k.agy,codex:k.codex,rows:combined(k),agyFailed:latest(k).failed});
}

async function query(k:Login,trigger:Trigger,used:boolean){
  if(due(latest(k).last,trigger,used,Date.now())){
    await gate(k.agy).run(trigger,()=>refreshAgy(k));
  }
}
let busy:Promise<void>|undefined;
async function sync(action:Action){
  const k=identity();
  if(action!=="read")notice="";
  let extra:Reading[]=[];
  const peers=hosts().peers.filter(p=>p.share);
  const results=await Promise.all(peers.map(p=>pull(p,k)));
  if(!unchanged(k,identity()))return;
  offline=results.filter(r=>!r).length;
  if(k.agy && action!=="codex"){
    const trigger=action==="agy"?"agy":action==="open"||action==="panel"?"panel":"auto";
    const used=trigger==="auto" && (active()||results.some(r=>r?.agy && r.active));
    const leader=coordinator(selfId(),peers.filter((_,i)=>results[i]?.agy).map(p=>p.id));
    const remote=peers.find(p=>p.id===leader);
    if(!due(latest(k).last,trigger,used,Date.now())){
      if(trigger==="agy")notice="已复用一分钟内的查询";
    }else if(!remote){
      await query(k,trigger,used);
    }else if(trigger!=="auto"){
      const fresh=await pull(remote,k,trigger);
      if(!fresh?.granted)notice="暂时无法联系额度查询主机，保留有效快照";
    }
  }else if(action==="agy")notice="未确认反重力登录";
  if((action==="codex"||action==="open")&&k.codex){
    const recent=combined(k).some(r=>r.source==="Codex"&&Date.now()-r.at<60000);
    if(action==="codex"&&recent)notice="已复用一分钟内的查询";
    else try{extra=await codex(k,action==="codex")}
    catch{notice="Codex 暂无新读数，保留有效快照"}
  }
  publish(k,extra);
}
function run(action:Action){
  if(busy)return busy;
  busy=sync(action).finally(()=>{busy=undefined});
  return busy;
}
export function registerQuota(server:PluginServerContext){
  const background=()=>void run("read").catch(()=>{notice="额度同步失败，稍后重试"});
  server.handle(exchange,async input=>{
    if(!hosts().peers.some(p=>p.share && p.id===input.sender))throw Error("未启用对端共享");
    const k=identity();
    const match={agy:accepts(k.agy,input.agy),codex:accepts(k.codex,input.codex)};
    // A caller can join a query, never a full sync that could be waiting on the caller.
    const granted=!!input.refresh && match.agy && selfId()<input.sender;
    if(granted && input.refresh){
      await query(k,input.refresh,false);
      publish(k);
    }
    const stamp=match.agy && officialTime(k);
    return {...match,granted,rows:selectRows(local(k),match),...(stamp?{official:stamp}:{}),
      ...(match.agy?{active:active(),failedAt:gate(k.agy).failedAt}:{})};
  });
  server.handle(quotaView,async({action})=>{
    if(action!=="read"){
      while(busy)await busy;
      await run(action);
    }
    const k=identity();
    const message=offline?"部分主机未连接，显示可用快照":"";
    return {host:hosts().label,peer:!offline,notice:latest(k).failed?failedNotice:notice||message,rows:combined(k)};
  });
  const first=setTimeout(background,2000),timer=setInterval(background,30000);
  return ()=>{clearTimeout(first);clearInterval(timer);snapshots.clear();gates.clear()};
}
