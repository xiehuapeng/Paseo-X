import { existsSync, readFileSync, renameSync, writeFileSync, watchFile, unwatchFile } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { RpcOutput } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { syncNow } from "../shared/manage";
import { z } from "zod";
import { codexActivity, codexChecks, doubaoGaps, syncMaxAge, syncMessage, warning, type CodexActivity, type CodexChecks, type DoubaoGaps, type Health } from "../shared/sync.ts";
import { hosts } from "./hosts.ts";

const wake = z.object({id:z.number().int().positive()});
const report = z.object({
  finished:z.number().positive(), errors:z.record(z.string(),z.unknown()),
  healthErrors:z.record(z.string(),z.unknown()).optional(),
  counts:z.record(z.string(),z.record(z.string(),z.number().int().nonnegative())).optional(),
  writerBusy:z.number().int().nonnegative().optional(),
  codexChecks:codexChecks.optional(),
  codexActivity:codexActivity.optional(),
  doubaoPartial:z.array(z.string()).optional(),
  doubaoGaps:doubaoGaps.optional(),
  manualSync:wake.extend({ok:z.boolean()}).nullish(),
  watch:z.boolean().optional(), lastSuccess:z.number().positive().nullish(),
  recoveredAt:z.number().positive().nullish(),
});

const archiveEntries=z.record(z.string(),z.object({
  threadId:z.string().min(1), name:z.string(), at:z.string(),
})).optional();
const archiveState=z.object({codexArchives:archiveEntries,agyArchives:archiveEntries});

export function syncDirectory(env=process.env, home=homedir()) {
  if(env.PASEO_X_SYNC_STATE) return env.PASEO_X_SYNC_STATE;
  const root=join(home,".paseo"), active=env.PASEO_HOME || root;
  const legacy=env.LOCALAPPDATA && join(env.LOCALAPPDATA,"PaseoSetup","sync");
  if(legacy && resolve(active)===resolve(root) &&
    (existsSync(join(legacy,"state.json")) || existsSync(join(legacy,"status.json")))) return legacy;
  return join(active,"paseo-x","native-sync");
}

// Archive membership persists across failed checks. Manual shelf entries always win.
export function nativeArchiveRows(hostId:string, manual:readonly {kind:string;id:string}[],dir=syncDirectory()) {
  const file=join(dir,"state.json");
  if(!existsSync(file)) return [];
  const state=archiveState.parse(JSON.parse(readFileSync(file,"utf8").replace(/^\uFEFF/,"")));
  const reserved=new Set(manual.filter(m=>m.kind==="agent").map(m=>m.id));
  const sources=[["codex",state.codexArchives],["agydesktop",state.agyArchives]] as const;
  return sources.flatMap(([source,entries])=>Object.entries(entries??{}).filter(([id])=>!reserved.has(id))
    .map(([id,{at,name}])=>({hostId,kind:"agent" as const,id,bucket:"archive" as const,at,name,source})));
}

export function readSync(dir=syncDirectory(), now=Date.now()/1000):
  {health?:Health; watch?:boolean; codexChecks?:CodexChecks; codexActivity?:CodexActivity; doubaoPartial?:string[]; doubaoGaps?:DoubaoGaps;
    manualSync?:z.infer<typeof report>["manualSync"]} {
  const file=join(dir,"status.json");
  if(!existsSync(file) && !existsSync(join(dir,"state.json"))) return {};
  try {
    const r=report.parse(JSON.parse(readFileSync(file,"utf8").replace(/^\uFEFF/,"")));
    const errors=r.healthErrors??r.errors;
    const failed=Object.keys(errors).some(k=>!k.includes(":"));
    const status=r.watch && now-r.finished>syncMaxAge ? "stale"
      : "state" in errors ? "state" : "storage" in errors ? "storage"
      : "host" in errors ? "host" : failed ? "partial"
      : r.watch===undefined ? "legacy" : !r.watch ? "manual"
      : r.recoveredAt && now-r.recoveredAt<600 ? "recovered" : "ok";
    const health:Health={status,lastSuccess:failed ? r.lastSuccess??null : r.finished};
    const pending:NonNullable<Health["pending"]>={retry:0,review:0,busy:0,writerBusy:r.writerBusy??0};
    for(const counts of Object.values(r.counts??{})) {
      pending.retry+=counts.retry??0;
      pending.review+=counts.review??0;
      pending.busy+=counts.busy??0;
    }
    const doubao=r.counts?.doubao;
    for(const key of ["partial","unreadable","empty"] as const) {
      if(doubao?.[key]) pending[key]=doubao[key];
    }
    // Native writer locks are already included in the provider's busy count.
    pending.busy=Math.max(0,pending.busy-pending.writerBusy);
    if(Object.values(pending).some(Boolean)) health.pending=pending;
    const checks=r.watch!==undefined && !failed && now-r.finished<syncMaxAge ? r.codexChecks : undefined;
    return {watch:r.watch===true,health,codexChecks:checks,codexActivity:checks && r.codexActivity,doubaoPartial:checks && r.doubaoPartial,
      doubaoGaps:checks && r.doubaoGaps,manualSync:r.manualSync};
  } catch {
    return {health:{status:"unreadable",lastSuccess:null}};
  }
}

// The worker atomically replaces status.json. Watch the path, not the old file handle.
export function watchHistory(push:(event:{activity:CodexActivity;manual?:number})=>Promise<void>,
                             dir=syncDirectory(), interval=1500) {
  const path=join(dir,"status.json");
  let previous="";
  function publish() {
    const {codexActivity:activity,manualSync}=readSync(dir);
    if(!activity) return;
    const event={activity,manual:manualSync?.ok ? manualSync.id : undefined};
    const key=JSON.stringify(event);
    if(previous===key) return;
    previous=key;
    void push(event).catch(()=>{if(previous===key)previous="";});
  }
  watchFile(path,{interval,persistent:false},publish);
  publish();
  return ()=>{unwatchFile(path,publish);};
}

// Only the host's existing watch process writes history. A poll with an ID never queues work.
export async function requestSync(requestId?:number,dir=syncDirectory(),waitMs=4000):Promise<RpcOutput<typeof syncNow>> {
  const now=Date.now();
  let status=readSync(dir);
  if(!status.watch || status.manualSync===undefined || status.health?.status==="stale") return {state:"unavailable"};
  if(requestId===undefined) {
    const path=join(dir,"sync-now.json");
    const last=status.manualSync?.id??0;
    const pending=existsSync(path)?wake.parse(JSON.parse(readFileSync(path,"utf8"))).id:0;
    if(pending>last && pending>now-120000 && pending<=now) {
      requestId=pending;
    } else {
      requestId=Math.max(now,last+1);
      writeFileSync(path+".tmp",JSON.stringify({id:requestId}),{mode:0o600});
      renameSync(path+".tmp",path);
    }
  }
  while(true) {
    const ack=status.manualSync;
    if(ack && ack.id===requestId) return {state:ack.ok?"done":"failed"};
    if(ack && ack.id>requestId) return {state:"failed"};
    if(Date.now()-now>=waitMs) return {state:"pending",requestId};
    await sleep(250);
    status=readSync(dir);
  }
}

// Poll on the owning daemon, even when no sidebar is open. Never send raw errors or session IDs.
export function syncMonitor(notifications:PluginServerContext["notifications"], dir=syncDirectory(), profile=hosts) {
  let watching=false, failures=0, alerted=false;
  return async () => {
    const {health,watch}=readSync(dir);
    if(watch!==undefined) watching=watch;
    const status=health?.status??"unreadable";
    if(!watching || !warning(status)) {
      failures=0;
      alerted=false;
      return;
    }
    if(++failures<3 || alerted) return;
    const result=await notifications.send({key:"session-sync", title:"Paseo-X 会话同步异常",
      body:profile().label+" · "+syncMessage[status]});
    alerted=result.status!=="rate_limited";
  };
}
