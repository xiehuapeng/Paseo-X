import { homedir } from "node:os";
import { join, isAbsolute, basename } from "node:path";
import { readFileSync, existsSync, writeFileSync, renameSync } from "node:fs";
import { z } from "zod";
import { execCommand, type PluginServerContext } from "@getpaseo/plugin/server";
import { hashAccountKey, toneFromUsedPct, unavailable, windowFromUsedPct, type UsageScope, type UsageReport } from "@getpaseo/plugin/server/usage";

const bucket = z.object({
  id:z.string(), remaining_fraction:z.number().min(0).max(1).nullish(),
  reset_time:z.string().nullish(), disabled:z.boolean().optional()
});
const quota = z.object({status:z.literal("SUCCESS"), command:z.object({
  name:z.literal("usage"), data:z.object({groups:z.array(z.object({buckets:z.array(bucket)}))})
})});
const labels:Record<string,string> = {
  "gemini-weekly":"Gemini · 每周", "gemini-5h":"Gemini · 5 小时",
  "3p-weekly":"Claude / GPT · 每周", "3p-5h":"Claude / GPT · 5 小时"
};
type Reading = {remainingPct:number,observedAt:string,resetsAt:string|null,source:string};
type Official = {fetchedAt:string,windows:Array<{id:string,remainingPct:number,resetsAt:string|null}>};

function stamp(value:string) {
  const d=new Date(value);
  return [d.getMonth()+1,d.getDate()].join("/")+" "+d.toTimeString().slice(0,5);
}

function localReport(profile:string, officialPath:string): UsageReport {
  const latest=join(profile,"quota-latest.json");
  const values:Record<string,Reading>=existsSync(latest) ? JSON.parse(readFileSync(latest,"utf8")).windows : {};
  if (existsSync(officialPath)) {
    const manual:Official=JSON.parse(readFileSync(officialPath,"utf8"));
    for(const w of manual.windows) {
      if (!values[w.id] || Date.parse(manual.fetchedAt)>Date.parse(values[w.id].observedAt))
        values[w.id]={...w,observedAt:manual.fetchedAt,source:"paseo-manual"};
    }
  }
  const ids=Object.keys(labels).filter(id=>{
    const w=values[id];
    return w && Number.isFinite(w.remainingPct) && Number.isFinite(Date.parse(w.observedAt)) &&
      (!w.resetsAt || Date.parse(w.resetsAt)>Date.now());
  });
  if (!ids.length) return {status:"available",windows:[],details:[
    {id:"empty",label:"暂无有效快照",value:"请刷新「反重力 · 官方查询」"}
  ]};
  const windows=ids.map(id=>{
    const w=values[id], weekly=id.endsWith("weekly"), used=100-w.remainingPct;
    return windowFromUsedPct({
      id,label:labels[id],shortLabel:(id.startsWith("3p")?"Claude/GPT ":"")+(weekly?"wk":"5h"),
      summary:id.startsWith("gemini-"),utilizationPct:used,tone:toneFromUsedPct(used),
      durationSeconds:weekly?604800:18000,resetsAt:w.resetsAt
    });
  });
  const details=ids.map(id=>({id,label:labels[id],value:
    (values[id].source==="local-models"?"本机 ":"官方 ")+stamp(values[id].observedAt)}));
  return {status:"available",observedAt:ids.map(id=>values[id].observedAt).sort()[0],windows,details};
}

export default function contribute(server:PluginServerContext) {
  const profile=join(homedir(),".gemini","antigravity");
  const settings=JSON.parse(readFileSync(join(process.env.PASEO_HOME || join(homedir(),".paseo"),"config.json"),"utf8").replace(/^\uFEFF/,""));
  const agent=settings.agents?.providers?.agydesktop;
  if (!agent || agent.enabled===false) return ()=>{};
  const officialPath=join(profile,"quota-official.json");
  const exe=agent.env?.AGY_APP_EXE || join(process.env.LOCALAPPDATA!,"agy","bin","agy.exe");
  const common={
    providers:["agydesktop"], icon:"icon.svg", input:z.object({}).strict(),
    async discover(scope:UsageScope) {
      if (scope.kind==="session" && scope.provider!=="agydesktop") return [];
      return [{key:hashAccountKey(profile),input:{},provider:"agydesktop",harness:"反重力"}];
    }
  };
  server.registerUsageSource({
    ...common,id:"agy-desktop-usage",label:"反重力",refresh:"automatic",cacheTtlMs:60000,
    async fetch() { return localReport(profile,officialPath); }
  });
  server.registerUsageSource({
    ...common,id:"agy-official-check",label:"反重力 · 官方查询",refresh:"manual",
    async fetch() {
      if (!isAbsolute(exe) || basename(exe).toLowerCase()!=="agy.exe") throw Error("未找到反重力 CLI");
      let response;
      try {
        const {stdout}=await execCommand(exe,["usage","--json"],{
          env:{...process.env,ANTIGRAVITY_HOME:profile},timeout:25000,maxBuffer:1024*1024
        });
        response=quota.parse(JSON.parse(stdout));
      } catch {
        throw new Error("未读取到反重力额度，请检查本机 agy 登录和连接。");
      }
      const windows=response.command.data.groups.flatMap(g=>g.buckets.flatMap(b=>{
        if (b.disabled || b.remaining_fraction==null) return [];
        return [{id:b.id,remainingPct:+(100*b.remaining_fraction).toFixed(2),
          resetsAt:b.reset_time && Date.parse(b.reset_time)>0?b.reset_time:null}];
      }));
      if (!windows.length) return unavailable({kind:"no_quota",detail:"本机账号没有可显示的订阅额度。"});
      const fetchedAt=new Date().toISOString();
      const temp=officialPath+"."+process.pid+".tmp";
      writeFileSync(temp,JSON.stringify({fetchedAt,windows}));
      renameSync(temp,officialPath);
      // Only the automatic card contributes meters to the sidebar.
      return {status:"available",observedAt:fetchedAt,windows:[],
        details:windows.map(w=>({id:w.id,label:labels[w.id]||w.id,value:"剩余 "+w.remainingPct+"%"}))};
    }
  });
  return ()=>{};
}
