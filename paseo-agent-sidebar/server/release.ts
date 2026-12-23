import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import { execCommand } from "@getpaseo/plugin/server";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { release, type ReleaseResult } from "../shared/release.ts";

export async function releaseOnHost(input:RpcInput<typeof release>, agent:AgentSnapshotPayload|null|undefined,
  home=process.env.PASEO_HOME||join(homedir(),".paseo")):Promise<ReleaseResult> {
  if(!agent || agent.id!==input.agentId || agent.provider!=="codex" || agent.archivedAt ||
      agent.internal || agent.background || agent.labels?.["paseo.parent-agent-id"]) {
    return {owner:"unknown",status:"unavailable",reason:"仅支持当前主机的 Codex 主会话"};
  }
  if(input.action==="release" && (agent.status==="running" || agent.status==="initializing" ||
      agent.activeTurn || agent.nextTurnPending || agent.waitingOn || agent.localWaitingOn ||
      agent.pendingPermissions?.length || agent.backgroundWork?.count)) {
    return {owner:"paseo",status:"busy",reason:"仍有任务、审批或排队消息"};
  }
  try {
    const config=JSON.parse(readFileSync(join(home,"config.json"),"utf8").replace(/^\uFEFF/,""));
    const dir=join(dirname(config.plugins["paseo-agent-sidebar"].path),"sync");
    const python=readFileSync(join(dir,"python-path.txt"),"utf8").trim();
    // The local worker rechecks ownership and idle eligibility at the point of release.
    const {stdout}=await execCommand(python,["-B","-X","utf8",join(dir,"release.py"),
      "--agent",input.agentId,"--action",input.action],{
      env:{...process.env,PASEO_HOME:home},timeout:20000,maxBuffer:65536,
    });
    return release.output.parse(JSON.parse(stdout));
  } catch {
    return {owner:"unknown",status:"unavailable",reason:"无法核实占用状态，请刷新后重试"};
  }
}
