import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerQuota } from "./server/quota";
import { registerInbox } from "./server/inbox";
import { assign, casual, archives, manage, emptyProjectArchive, view } from "./shared/manage";
import { assignProject, createCasual, expire, listArchive, listView, manageItem } from "./server/manage";

export default function contribute(server: PluginServerContext) {
  const stopQuota=registerQuota(server);
  const stopInbox = registerInbox(server);
  server.registerSettings(emptyProjectArchive);
  server.handle(casual, createCasual);
  server.handle(assign, assignProject);
  server.handle(manage, manageItem);
  server.handle(archives, listArchive);
  server.handle(view, listView);
  const check=()=>expire().catch(()=>console.warn("回收站状态无法核实，已暂停清理。"));
  const initial=setTimeout(check, 30000);
  const timer=setInterval(check, 60*60*1000);
  return ()=>{clearTimeout(initial);clearInterval(timer);stopInbox();stopQuota();};
}
