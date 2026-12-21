import {homedir} from "node:os";
import {createHash,randomUUID} from "node:crypto";
import {join,basename,isAbsolute} from "node:path";
import {existsSync,readFileSync,writeFileSync,renameSync} from "node:fs";
import {execCommand,type PluginServerContext} from "@getpaseo/plugin/server";
import {createHostClient} from "@getpaseo/client/node";
import {z} from "zod";
import {quotaView,exchange,reading,type Reading,type Service} from "../shared/quota";
import {needsAgy,isAgy,merge,accepts,selectRows} from "./quota-merge";
import {hosts,localEndpoint} from "./hosts";

const profile=join(homedir(),".gemini","antigravity");
const dir=join(process.env.PASEO_HOME || join(homedir(),".paseo"));
const official=join(profile,"quota-official.json");
const shared=join(dir,"quota-x2.json");
const profileHosts=hosts();
const paired=profileHosts.peers.find(p=>p.share);
const machine={label:profileHosts.label,peer:paired?.id,endpoint:paired?"ssh://"+paired.ssh:""};
const host=machine.label;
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
  return merge([...rows,...rowsFor(file(shared),k).filter(r=>r.host===host)],Date.now());
}
type Match={agy:boolean;codex:boolean};
let channel:ReturnType<typeof createHostClient>|undefined;
let onlineAt=0;
let notice="";
let match:Match|undefined;
const update=(k:Login,rows:Reading[],matched?:Match)=>{
  const stored=rowsFor(file(shared),k).filter(r=>r.host===host||!matched||(isAgy(r.id)?matched.agy:matched.codex));
  const all=merge([...stored,...local(k),...rows],Date.now());
  save(shared,{agy:k.agy,codex:k.codex,rows:all});
  return all;
};
let lastAttempt=0;
function claimRefresh(){
  if(Date.now()-lastAttempt<60000)return false;
  lastAttempt=Date.now();
  return true;
}
async function exchangeNow(k:Login,claim=false){
  const c=channel??=createHostClient(machine.endpoint,{clientType:"cli",clientId:randomUUID(),connectTimeoutMs:6000,reconnect:{enabled:false}});
  try{
    if(!c.getLastServerInfoMessage())await c.connect();
    if(c.getLastServerInfoMessage()?.serverId!==machine.peer)throw Error("主机不匹配");
    const request=async(rows:Reading[],reserve=false)=>z.object({rows:z.array(reading).max(10),granted:z.boolean().optional(),agy:z.boolean(),codex:z.boolean()})
      .parse(await c.invokePluginRpc("paseo-agent-sidebar",exchange.name,{agy:k.agy,codex:k.codex,rows,claim:reserve}));
    const first=await request([],claim);
    const outbound=selectRows(local(k),first);
    const result=outbound.length?await request(outbound):first;
    const live=identity();
    if(live.agy!==k.agy || live.codex!==k.codex)return;
    match=result;
    update(k,selectRows(result.rows,result),result);
    onlineAt=Date.now();
    return first.granted;
  }catch{
    channel=undefined;onlineAt=0;
    await c.close().catch(()=>{});
  }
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
async function codex(k:Login,force:boolean){
  const c=createHostClient(localEndpoint(),{clientType:"cli",clientId:randomUUID(),connectTimeoutMs:3500,reconnect:{enabled:false}});
  const id="codex:"+k.id;
  try{
    await c.connect();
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
  let current=update(k,[]);
  if((action==="wake"||action==="open") && k.agy && needsAgy(current)){
    // Paired hosts reserve one automatic query before either calls the provider.
    const granted=machine.endpoint && host==="笔记本" ? await exchangeNow(k,true) : true;
    current=update(k,[]);
    if(granted!==false && needsAgy(current) && claimRefresh()){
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
  update(k,extra);
  if(host==="笔记本" && machine.endpoint)await exchangeNow(k);
}
function run(action:"read"|"wake"|"open"|"agy"|"codex"){
  if(busy)return busy;
  busy=sync(action).finally(()=>{busy=undefined});
  return busy;
}
export function registerQuota(server:PluginServerContext){
  const background=()=>void run("read").catch(()=>{onlineAt=0});
  server.handle(exchange,input=>{
    if(!paired||host!=="台式机")throw Error("仅接收已配对笔记本的请求");
    const k=identity();
    const agy=accepts(k.agy,input.agy),codex=accepts(k.codex,input.codex);
    const incoming=selectRows(input.rows.filter(r=>r.host==="笔记本"),{agy,codex});
    match={agy,codex};
    const merged=update(k,incoming,match);
    const granted=input.claim && agy ? needsAgy(merged) && claimRefresh() : undefined;
    onlineAt=Date.now();
    return {agy,codex,granted,rows:selectRows(local(k),match)};
  });
  server.handle(quotaView,async({action})=>{
    if(action!=="read"){
      while(busy)await busy;
      await run(action);
    }
    const k=identity();
    const message=match&&(!match.agy||!match.codex)?"未匹配的账号仅显示本机数据":"";
    return {host,peer:!machine.endpoint||Date.now()-onlineAt<90000,notice:notice||message,rows:merge([...local(k),...rowsFor(file(shared),k)],Date.now())};
  });
  const first=setTimeout(background,2000),timer=setInterval(background,30000);
  return ()=>{clearTimeout(first);clearInterval(timer);void channel?.close()};
}