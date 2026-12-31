import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerQuota } from "./server/quota";
import { registerInbox } from "./server/inbox";
import { syncMonitor, watchHistory } from "./server/sync";
import { assign, casual, archives, manage, emptyProjectArchive, historyUpdates, syncNow, view } from "./shared/manage";
import { release } from "./shared/release";
import { assignProject, createCasual, expire, listArchive, listView, manageItem, releaseAgent, syncHost } from "./server/manage";

export default function contribute(server: PluginServerContext) {
  const stopQuota=registerQuota(server);
  const stopInbox = registerInbox(server);
  const monitor=syncMonitor(server.notifications);
  const healthTimer=setInterval(()=>monitor().catch(()=>console.warn("同步异常通知待重试")),60000);
  server.registerSettings(emptyProjectArchive);
  server.handle(casual, createCasual);
  server.handle(assign, assignProject);
  server.handle(manage, manageItem);
  server.handle(release, releaseAgent);
  server.handle(archives, listArchive);
  server.handle(view, listView);
  server.handle(historyUpdates,(_input,{push})=>watchHistory(push));
  server.handle(syncNow, syncHost);
  const check=()=>expire().catch(()=>console.warn("回收站状态无法核实，已暂停清理。"));
  const initial=setTimeout(check, 30000);
  const timer=setInterval(check, 60*60*1000);
  return ()=>{clearTimeout(initial);clearInterval(timer);clearInterval(healthTimer);stopInbox();stopQuota();};
}
