import {localEndpoint} from "./hosts";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { defineRpc } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createHostClient } from "@getpaseo/client/node";
import { z } from "zod";
import { inboxItem, inboxRead } from "../shared/inbox";
import { readShelf, serialized } from "./shelf";

const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
const root = join(home,"muse-inbox");
const pending = join(root,"pending");
const receipt = join(root,"received");
const envelope = inboxItem.extend({
  seq:z.number().int(),
  agentId:z.string().min(1), sessionId:z.string().regex(/^[a-zA-Z0-9_-]+$/), threadId:z.string().min(1),
});
type Message = z.infer<typeof envelope>;
const drain = defineRpc({
  name:"sidebar.muse.drain", input:z.object({}), output:z.object({delivered:z.number(),waiting:z.number()}),
});

function bound(m:Message, cwd:string) {
  const file=join(process.env.LOCALAPPDATA!,"museai-acp","sessions",m.sessionId+".json");
  if(!existsSync(file)) return false;
  const s=JSON.parse(readFileSync(file,"utf8"));
  return s.session_id===m.sessionId && s.paseo_thread_id===m.threadId && s.mode==="cloud_muse"
    && resolve(s.cwd).toLowerCase()===resolve(cwd).toLowerCase();
}

function queue() {
  return existsSync(pending) ? readdirSync(pending).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)) : [];
}

export function registerInbox(server:PluginServerContext) {
  server.handle(inboxRead,({agentId,id},{paseo})=>serialized(async()=>{
    const agent=paseo.agents.ref(agentId);
    const a=(await agent.refresh())?.agent;
    if(a?.provider!=="museai" || a.metadata?.museUnread!==id) return false;
    await agent.setMetadata({museUnread:null});
    return true;
  }));

  server.handle(drain,(_,{paseo})=>serialized(async()=>{
    let delivered=0;
    const batch=queue();
    const items=batch.map(name=>({...JSON.parse(readFileSync(join(pending,name),"utf8")),name}))
      .sort((a,b)=>a.seq-b.seq);
    for(const item of items) {
      const m=envelope.parse(item);
      if(m.id+".json"!==item.name) throw Error("Invalid inbox item");
      const file=join(pending,item.name), done=join(receipt,item.name);
      if(existsSync(done)){unlinkSync(file);continue;}
      const agent=paseo.agents.ref(m.agentId);
      const a=(await agent.refresh())?.agent;
      if(!a || a.provider!=="museai" || a.persistence?.sessionId!==m.sessionId || a.archivedAt ||
          a.internal || a.background || !["idle","closed"].includes(a.status) ||
          !bound(m,a.cwd) || readShelf().some(s=>s.kind==="agent" && s.id===m.agentId)) continue;
      const page=await agent.timeline.refetch({direction:"tail",limit:80});
      if(page.error) throw Error("Timeline unavailable");
      // An append may have succeeded just before the plugin was reloaded.
      if(!page.entries.some(e=>e.item.type==="plugin" && e.item.id===m.id)) {
        await agent.timeline.append({type:"plugin",id:m.id,kind:"muse-inbox",version:1,
          data:{id:m.id,text:m.text}});
      }
      await agent.setMetadata({museUnread:m.id});
      const result=await server.notifications.send({title:"Muse.ai",body:"有一条新消息",key:m.id,
        open:{type:"agent",agentId:m.agentId}});
      mkdirSync(receipt,{recursive:true});
      writeFileSync(done+".tmp", JSON.stringify({at:Date.now(),notification:
        result.status==="suppressed" ? result.reason : result.status}));
      renameSync(done+".tmp",done);
      unlinkSync(file);
      delivered++;
    }
    return {delivered,waiting:queue().length};
  }));

  let running=false;
  async function check() {
    if(running || !queue().length) return;
    running=true;
    const client=createHostClient(localEndpoint(),{clientType:"cli",clientId:randomUUID(),
      reconnect:{enabled:false},connectTimeoutMs:5000});
    try {
      await client.connect();
      if(client.getLastServerInfoMessage()?.serverId!==readFileSync(join(home,"server-id"),"utf8").trim())
        throw Error("Wrong inbox host");
      await client.invokePluginRpc("paseo-agent-sidebar",drain.name,{});
    } finally {running=false;await client.close();}
  }
  const timer=setInterval(()=>check().catch(()=>console.warn("Muse 收件待重试")),10000);
  return ()=>clearInterval(timer);
}
