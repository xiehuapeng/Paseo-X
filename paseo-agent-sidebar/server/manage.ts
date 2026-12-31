import {hosts,localEndpoint,endpoint} from "./hosts";
import { nativeArchiveRows, readSync, requestSync } from "./sync";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { mkdirSync } from "node:fs";
import { join, relative } from "node:path";
import { projectLinks } from "../shared/project-links";
import { createHostClient } from "@getpaseo/client/node";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { assign, casual, archives, manage, marker, syncNow, view, type Marker, type Target } from "../shared/manage";
import { release } from "../shared/release";
import { releaseOnHost } from "./release";
import { month, readShelf, replace, same, serialized, type Saved } from "./shelf";

type Client = ReturnType<typeof createHostClient>;
type Input = RpcInput<typeof manage>;
const changed = "内容已变化，请返回重新核对。";

function remoteHost(hostId:string) {
  const peer=hosts().peers.find(p=>p.id===hostId);
  return peer && endpoint(peer);
}

// A remote action is executed by the target plugin. The machine owning the history owns the recycle bin.
async function atHost<T>(hostId:string, fn:(c:Client)=>Promise<T>, remote?:{name:string; input:unknown}) {
  const endpoint=remote && remoteHost(hostId);
  const c=createHostClient(endpoint || localEndpoint(), {
    clientType:"cli",clientId:randomUUID(),reconnect:{enabled:false},connectTimeoutMs:10000,
  });
  try {
    await c.connect();
    if(c.getLastServerInfoMessage()?.serverId!==hostId) throw Error("主机不匹配，已取消。");
    if(endpoint && remote) return await c.invokePluginRpc("paseo-agent-sidebar",remote.name,remote.input) as T;
    return await fn(c);
  } finally {await c.close();}
}

const chatRoot = join(homedir(),"Documents","Codex");

export function createCasual(input:RpcInput<typeof casual>) {
  return atHost(input.hostId,async c=>{
    const now=new Date();
    const date=[now.getFullYear(),String(now.getMonth()+1).padStart(2,"0"),String(now.getDate()).padStart(2,"0")].join("-");
    const parent=join(chatRoot,date);
    mkdirSync(parent,{recursive:true});
    // Codex Desktop only recognizes lowercase slugs for generated workspaces.
    const cwd=join(parent,"new-chat-"+randomUUID().slice(0,8));
    mkdirSync(cwd);
    const {id}=await c.createAgent({provider:"codex",cwd,labels:{nativeProject:"随便聊",codexPlacement:"casual"}});
    return {id};
  },{name:casual.name,input});
}

async function agents(c: Client, archivedOnly = false) {
  const filter = archivedOnly ? { archivedOnly, excludeSubagents: true } : {};
  const read = (cursor?: string) => c.fetchAgents({ filter, includeBackground: !archivedOnly, page: { limit: 200, cursor } });
  let page = await read();
  const rows = [...page.entries];
  while (page.pageInfo.hasMore && page.pageInfo.nextCursor) {
    page = await read(page.pageInfo.nextCursor);
    rows.push(...page.entries);
  }
  return rows.map(e => e.agent);
}

async function archivedSpaces(c: Client) {
  let page = await c.listArchivedWorkspaces({ limit: 100 });
  const rows = [...page.workspaces];
  while (page.hasMore && page.workspaces.length) {
    const { workspaceId, archivedAt } = page.workspaces[page.workspaces.length-1];
    page = await c.listArchivedWorkspaces({ limit: 100, before: { workspaceId, archivedAt } });
    rows.push(...page.workspaces);
  }
  return rows;
}


const stored = (hostId:string)=>readShelf().filter(r=>r.hostId===hostId);
function archiveRows(hostId:string): (Marker & {source?:"codex"|"agydesktop"})[] {
  const manual=stored(hostId).map(r=>marker.parse(r));
  return [...manual,...nativeArchiveRows(hostId,manual)];
}

export function listView(input:RpcInput<typeof view>) {
  return atHost(input.hostId,async()=>{
    const {health:sync,codexChecks,codexActivity,doubaoPartial,doubaoGaps}=readSync();
    const items=archiveRows(input.hostId).map(({id,hostId,kind,bucket,provider})=>({id,hostId,kind,bucket,provider}));
    return {items,sync,codexChecks,codexActivity,doubaoPartial,doubaoGaps};
  },{name:view.name,input});
}

export function syncHost(input:RpcInput<typeof syncNow>) {
  return atHost(input.hostId,()=>requestSync(input.requestId),{name:syncNow.name,input});
}

export function releaseAgent(input:RpcInput<typeof release>) {
  return atHost(input.hostId,async c=>{
    const snapshot=await c.fetchAgent({agentId:input.agentId});
    return releaseOnHost(input,snapshot?.agent);
  },{name:release.name,input});
}

export function listArchive(input:RpcInput<typeof archives>) {
  const {hostId}=input;
  return atHost(hostId,async c=>{
    const [spaces,sessions]=await Promise.all([archivedSpaces(c),agents(c,true)]);
    const folders=new Set(spaces.map(w=>w.workspaceId));
    // Older clients reject the whole list if any source is not Codex.
    const rows:RpcOutput<typeof archives>["rows"]=archiveRows(hostId)
      .filter(row=>input.includeAgy || row.source!=="agydesktop");
    for(const w of spaces) rows.push({hostId,kind:"workspace",id:w.workspaceId,bucket:"native",
      name:w.projectName===w.name?w.name:w.projectName+" · "+w.name, at:w.archivedAt});
    for(const a of sessions) {
      if(!a.archivedAt || (a.workspaceId && folders.has(a.workspaceId)) || rows.some(r=>r.kind==="agent" && r.id===a.id)) continue;
      rows.push({hostId,kind:"agent",id:a.id,bucket:"native",name:a.title||a.provider,at:a.archivedAt});
    }
    return {rows:rows.sort((a,b)=>b.at.localeCompare(a.at))};
  },{name:archives.name,input});
}

type Agent = Awaited<ReturnType<typeof agents>>[number];
function isBusy(a: Agent) {
  return !!(a.status === "running" || a.status === "initializing" || a.activeTurn ||
    a.pendingPermissions?.length || (a.backgroundWork?.runningCount ?? a.backgroundWork?.count));
}

async function readTarget(c: Client, t: Target) {
  if (t.kind === "workspace") {
    const w = (await c.listArchivedWorkspaces({workspaceId:t.id, limit:1})).workspaces.find(i => i.workspaceId === t.id);
    if (!w) throw Error(changed);
    return { name:w.projectName + " · " + w.name, path:"", archived:true, count:w.agents.length,
      spaces:[], sessions:[], terminals:[], canArchive:false, archivedAt:w.archivedAt };
  }
  if (t.kind === "agent") {
    const a = (await c.fetchAgent({agentId:t.id}))?.agent;
    if (!a || a.id !== t.id) throw Error(changed);
    const sessions = [a];
    if (!a.archivedAt) {
      const all = await agents(c);
      const linked = new Set([a.id]);
      for (const parent of sessions) {
        for (const sub of all) {
          if (sub.labels?.["paseo.parent-agent-id"] !== parent.id || linked.has(sub.id)) continue;
          linked.add(sub.id);
          sessions.push(sub);
        }
      }
    }
    return { name:a.title || a.provider, path:a.cwd, archived:!!a.archivedAt, count:sessions.length,
      spaces:[], sessions, terminals:[], canArchive:!a.archivedAt, archivedAt:a.archivedAt };
  }
  const [projects, work, all, terms] = await Promise.all([
    c.listProjects(), c.fetchWorkspaces({filter:{projectId:t.id},includeBackground:true,page:{limit:200}}),
    agents(c), c.listTerminals(),
  ]);
  const p = projects.projects.find(p => p.projectId === t.id);
  if (!p || work.pageInfo.hasMore) throw Error("项目不存在或无法完整列出工作区。");
  const spaces = work.entries.filter(w => w.projectId === t.id);
  const ids = new Set(spaces.map(w => w.id));
  const sessions = all.filter(a => a.workspaceId && ids.has(a.workspaceId) && !a.archivedAt &&
    (!t.provider || (a.labels?.originAgent || a.provider)===t.provider));
  const terminals = terms.terminals.filter(t => t.workspaceId && ids.has(t.workspaceId));
  const canArchive = spaces.length > 0 && spaces.every(w => ["directory","local_checkout"].includes(w.workspaceKind));
  return {name:p.projectDisplayName, path:p.projectRootPath, archived:false, count:sessions.length,
    spaces, sessions, terminals, canArchive, archivedAt:null};
}


const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");

async function projectChoices(c:Client,hostId:string) {
  const [{projects},all,work]=await Promise.all([
    c.listProjects(),agents(c),c.fetchWorkspaces({page:{limit:200}}),
  ]);
  if(work.pageInfo.hasMore) throw Error("无法完整列出此主机的工作区。");
  const active=new Set(all.filter(a=>a.provider==="codex" && !a.background && !a.archivedAt &&
    a.labels?.nativeProject!=="随便聊").map(a=>a.workspaceId));
  const ids=new Set(work.entries.filter(w=>active.has(w.id) && !w.archivingAt).map(w=>w.projectId));
  for(const link of projectLinks) if(link.hostId===hostId && link.provider==="codex") ids.add(link.projectId);
  const excluded=stored(hostId).filter(m=>m.kind==="project" && (!m.provider || m.provider==="codex"));
  return projects.filter(p=>{
    if(excluded.some(m=>m.id===p.projectId)) return false;
    return ids.has(p.projectId) && !/^\d{4}-\d{2}-\d{2}[/\\]/.test(relative(chatRoot,p.projectRootPath));
  }).map(p=>({id:p.projectId,name:p.projectDisplayName,path:p.projectRootPath}))
    .sort((a,b)=>a.name.localeCompare(b.name,"zh-CN"));
}

export function assignProject(input:RpcInput<typeof assign>) {
  const {id,hostId,projectId,revision}=input;
  return atHost(hostId,c=>serialized(async()=>{
    const {preview:p}=await inspect(c,{kind:"agent",hostId,id});
    if(!p.casual || p.archived || p.entry || p.revision!==revision ||
       (projectId!==null && !p.choices?.some(t=>t.id===projectId))) throw Error(changed);
    await c.setAgentMetadata(id,{sidebarProjectId:projectId});
    return {id};
  }),{name:assign.name,input});
}

async function inspect(c:Client,t:Target) {
  const {hostId,kind,id,provider}=t;
  const manual=stored(hostId);
  const saved=manual.find(r=>same(t,r));
  if(kind==="agent" && !saved) {
    const native=nativeArchiveRows(hostId,manual).find(row=>row.id===id);
    if(native) {
      const app=native.source==="codex" ? "Codex" : "反重力";
      throw Error(`已在 ${app} 归档，请在 ${app} 中恢复。`);
    }
  }
  const {name,path,archived,count,spaces,sessions,terminals,archivedAt}=await readTarget(c,t);
  const queued=await Promise.all(sessions.filter(a=>!a.archivedAt).map(a=>c.listAgentQueue(a.id)));
  const busy=sessions.some(isBusy)||spaces.some(w=>!!w.archivingAt)||queued.some(q=>q.items.length>0);
  const fingerprint=digest([hostId,kind,id,provider,name,path,archivedAt,
    spaces.map(w=>[w.id,w.workspaceKind]).sort(),
    sessions.map(a=>[a.id,a.provider,a.updatedAt,a.lastUserMessageAt,a.persistence?.sessionId]).sort(),
    terminals.map(t=>t.id).sort()]);
  const linked=sessions.filter(a=>a.provider==="codex" || a.provider==="opencode").length;
  const a=sessions[0];
  const casual=kind==="agent" && a?.provider==="codex" && a.labels?.nativeProject==="随便聊";
  const assigned=casual && typeof a.metadata?.sidebarProjectId==="string" ? a.metadata.sidebarProjectId : undefined;
  const choices=casual && !archived && !saved ? await projectChoices(c,hostId) : undefined;
  const preview:RpcOutput<typeof manage> = {
    revision:digest([fingerprint,saved,assigned,choices]),casual,assigned,choices,name,path,archived,sessions:count,workspaces:spaces.length,
    terminals:terminals.length,busy,canArchive:!archived,providers:[...new Set(sessions.map(a=>a.provider))],
    canSync:kind==="agent" && sessions[0]?.provider==="codex" && !!sessions[0].persistence?.sessionId,
    linked,worktree:spaces.some(w=>!["directory","local_checkout"].includes(w.workspaceKind)),
    entry:saved && marker.parse(saved),
  };
  return {preview,fingerprint,saved};
}

// 0.22.1 removes a project's registration by archiving all active workspaces, including native Codex threads.
async function finalize(c:Client, row:Saved, p:RpcOutput<typeof manage>, nativeOK:boolean) {
  if (row.kind==="agent") await c.deleteAgent(row.id);
  else if(row.kind==="project" && !row.provider) {
    if(p.worktree || p.terminals || c.getLastServerInfoMessage()?.version!=="0.22.1")
      throw Error("有独立工作树、已打开的终端或服务版本已变化，请先核对。");
    if(p.linked && !nativeOK) throw Error("该项目仍关联原生会话，需要单独确认联动。");
    await c.removeProject(row.id);
  } else throw Error(changed);
  replace(row,undefined,row.kind==="project");
}

async function apply(c:Client,input:Input) {
  const {kind,id,hostId,provider,action}=input;
  if(provider && kind!=="project") throw Error(changed);
  const {preview:p,fingerprint,saved}=await inspect(c,input);
  if(action==="preview") return p;
  if(input.revision!==p.revision) throw Error(changed);
  if(action==="restore" && saved) {
    replace(input,saved.previous ? {...saved,...saved.previous,previous:undefined,due:undefined,held:undefined,nativeOK:false} : undefined);
    return p;
  }
  if(saved?.bucket==="trash" && action!=="purge") throw Error(changed);
  if(p.busy && !["hide","archive"].includes(action)) throw Error("还有执行中、待审批或排队的任务。");
  if(action==="restore" && p.archived) {
    if(!input.confirmNative) throw Error("请确认恢复原生记录。");
    if(kind==="workspace") await c.undoWorkspaceArchive(id);
    else await c.refreshAgent(id);
  } else if(action==="native" && !p.archived && p.canSync && input.confirmNative) {
    await c.archiveAgent(id);
    if(saved) replace(input);
  } else if(action==="purge" && saved?.bucket==="trash" && saved.due && Date.parse(saved.due)<=Date.now()) {
    await finalize(c,saved,p,!!input.confirmNative);
  } else if(kind!=="workspace" && (action==="delete" || action==="hide" || action==="archive")) {
    const trash=action==="delete";
    if((trash && provider) || (p.archived && !trash)) throw Error(changed);
    if(trash && kind==="project" && (p.worktree || p.terminals)) throw Error("该项目包含独立工作树或仍有终端，请先核对。");
    const now=Date.now();
    replace(input,{kind,id,hostId,provider,name:p.name,at:new Date(now).toISOString(),
      bucket:trash?"trash":action==="hide"?"hidden":"archive", fingerprint,
      nativeOK:!!input.confirmNative && trash && kind==="project" && p.linked>0,
      previous:trash && saved && saved.bucket!=="trash" ? {bucket:saved.bucket,at:saved.at} : undefined,
      due:trash ? new Date(now+month).toISOString() : undefined});
  } else throw Error(changed);
  return p;
}

export function manageItem(input:Input) {
  return atHost(input.hostId,c=>input.action==="preview" ? inspect(c,input).then(v=>v.preview) :
    serialized(()=>apply(c,input)),{name:manage.name,input});
}

export async function expire() {
  const due=readShelf().filter(r=>r.bucket==="trash" && r.due && Date.parse(r.due)<=Date.now() && !r.held);
  for(const item of due) await serialized(async()=>{
    const row=readShelf().find(r=>same(r,item));
    if(!row || row.at!==item.at || row.bucket!=="trash" || row.held) return;
    try {
      await atHost(row.hostId,async c=>{
        const {preview,fingerprint}=await inspect(c,row);
        if(fingerprint!==row.fingerprint || preview.busy) throw Error(changed);
        await finalize(c,row,preview,row.nativeOK);
      });
    } catch {replace(row,{...row,held:true});}
  });
}
