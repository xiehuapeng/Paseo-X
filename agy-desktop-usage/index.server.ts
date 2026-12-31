import {homedir} from "node:os";
import {join} from "node:path";
import {readFileSync,existsSync} from "node:fs";
import {z} from "zod";
import type {PluginServerContext} from "@getpaseo/plugin/server";
import {hashAccountKey,toneFromUsedPct,windowFromUsedPct,type UsageReport} from "@getpaseo/plugin/server/usage";

const labels:Record<string,string>={"gemini-weekly":"Gemini · 每周","gemini-5h":"Gemini · 5 小时",
  "3p-weekly":"Claude / GPT · 每周","3p-5h":"Claude / GPT · 5 小时"};
const dir=process.env.PASEO_HOME||join(homedir(),".paseo");
function read(path:string){return existsSync(path)?JSON.parse(readFileSync(path,"utf8").replace(/^\uFEFF/,"")):null}
function account(){
  const name=read(join(process.env.APPDATA!,"Antigravity","app_storage.json"))?.["agy.onboarding.lastLoginUsername"];
  return name?.trim()?hashAccountKey("agy:"+name.trim().toLowerCase()):"";
}
function report():UsageReport{
  const state=read(join(dir,"quota-x2.json"));
  const now=Date.now(),key=account();
  const rows:{id:string;at:number;pct:number;reset:number|null;host:string;source:string}[]=
    key && state?.agy===key ? state.rows.filter((r:{id:string;at:number;reset:number|null})=>
      Object.hasOwn(labels,r.id)&&(r.reset===null?now-r.at<86400000:r.reset>now)):[];
  const failure=key && state?.agy===key && state.agyFailed;
  if(!rows.length)return {status:"available",windows:[],details:[{id:"empty",label:failure?"官方查询失败，稍后自动重试":"没有有效快照",value:"侧栏 → 共享额度 → 查官方"}]};
  const windows=rows.map(r=>{
    const weekly=r.id.endsWith("weekly");
    return windowFromUsedPct({id:r.id,label:labels[r.id],shortLabel:(r.id.startsWith("3p")?"Claude/GPT ":"")+(weekly?"wk":"5h"),
      summary:r.id.startsWith("gemini-"),utilizationPct:100-r.pct,tone:toneFromUsedPct(100-r.pct),
      durationSeconds:weekly?604800:18000,resetsAt:r.reset?new Date(r.reset).toISOString():null});
  });
  const details=[...new Set(rows.map(r=>{
    const d=new Date(r.at);
    return r.host+" · "+r.source+" "+(d.getMonth()+1)+"/"+d.getDate()+" "+d.toTimeString().slice(0,5)+(now-r.at>=1800000?" · 已过时":"");
  }))].map((value,i)=>({id:"source"+i,label:"数据来源",value}));
  if(failure)details.push({id:"error",label:"官方查询失败",value:"保留有效快照，稍后自动重试"});
  details.push({id:"query",label:"精确额度与官方查询",value:"侧栏 → 共享额度"});
  return {status:"available",observedAt:new Date(Math.min(...rows.map(r=>r.at))).toISOString(),windows,details};
}

export default function contribute(server:PluginServerContext){
  const provider=read(join(dir,"config.json")).agents?.providers?.agydesktop;
  if(!provider||provider.enabled===false)return ()=>{};
  server.registerUsageSource({
    id:"agy-desktop-usage",label:"反重力",icon:"icon.svg",providers:["agydesktop"],input:z.object({}).strict(),
    refresh:"automatic",cacheTtlMs:30000,
    async discover(scope){
      if(scope.kind==="session"&&scope.provider!=="agydesktop")return [];
      return [{key:hashAccountKey(join(homedir(),".gemini","antigravity")),input:{},provider:"agydesktop",harness:"反重力"}];
    },
    async fetch(){return report()}
  });
  return ()=>{};
}