import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import type { AgentRef, ProjectRef, WorkspaceRef } from "@getpaseo/plugin/client";
import { projectLinks } from "./project-links.ts";

export const modes = { provider: "按 Agent", project: "项目", host: "主机", recent: "最近" };
export type Mode = keyof typeof modes;

type Bucket<T> = { key: string; title: string | null; items: readonly T[] };
export type Scope = {hostId:string; id:string; kind:string; provider?:string; bucket:string};
export function isSuppressed(markers:readonly Scope[], ref:ProjectRef | AgentRef, provider?:string) {
  return markers.some(m=>m.hostId===ref.hostId && m.kind===ref.kind && m.id===ref.id && (!m.provider || m.provider===provider));
}

type Input = {
  markers?: readonly Scope[];
  projects: readonly Bucket<ProjectRef>[];
  workspaces: readonly Bucket<WorkspaceRef>[];
  agents: readonly AgentRef[];
  byWorkspace: readonly Bucket<AgentRef>[];
  byProvider: readonly Bucket<AgentRef>[];
  byNativeProject: readonly Bucket<AgentRef>[];
  byAssignment?: readonly Bucket<AgentRef>[];
  hosts: readonly { serverId: string; label: string; status?: string }[];
};

export function providerGroup(agent: Pick<PluginAgentSnapshot, "labels" | "provider">) {
  return agent.labels.originAgent || agent.provider;
}

export function nativeProjectGroup(agent: Pick<PluginAgentSnapshot, "labels">) {
  return agent.labels.nativeProject?.trim() || [];
}

export function assignmentGroup(a: Pick<PluginAgentSnapshot,"metadata"|"provider"|"labels">) {
  const id=a.metadata.sidebarProjectId;
  return a.provider==="codex" && a.labels.nativeProject==="随便聊" && typeof id==="string" ? id : [];
}

export const providerNames: Record<string, string> = {
  codex: "Codex", museai: "Muse.ai", muse: "Muse Code", claude: "Claude Code",
  agydesktop: "反重力", antigravity: "反重力 CLI", dsh: "DeepSeek Harness", traecli: "TRAE",
  doubao: "豆包工作", opencode: "OpenCode", copilot: "GitHub Copilot", pi: "Pi",
};

type Section = {
  kind: "provider" | "host" | "project" | "other";
  id: string;
  label: string;
  project?: ProjectRef;
  targets?: ProjectRef[];
  provider?: string;
  hostId?: string;
  casual?: boolean;
};

export type TreeNode =
  | (Section & { key: string; count: number; children: TreeNode[] })
  | { kind: "projectLink"; key: string; project: ProjectRef; label: string; count: 0; provider?:string }
  | { kind: "agent"; key: string; ref: AgentRef; provider: string; linked?: boolean }
  | { kind: "workspace"; key: string; ref: WorkspaceRef; host: string };

const providerOrder = new Map(["codex", "agydesktop", "dsh", "museai"].map((id, i) => [id, i]));
function compareBranches(hostOrder: Map<string,number>, a: TreeNode, b: TreeNode) {
  if (!("id" in a) || !("id" in b)) return 0;
  const rank = (node: Section) => node.kind === "host"
    ? hostOrder.get(node.id) ?? hostOrder.size
    : providerOrder.get(node.id) ?? providerOrder.size;
  return rank(a) - rank(b) || a.label.localeCompare(b.label, "zh-CN") || a.id.localeCompare(b.id);
}

function indexGroups<T extends { key: string }>(groups: readonly Bucket<T>[]) {
  const result = new Map<string, string>();
  for (const group of groups) {
    for (const item of group.items) result.set(item.key, group.key);
  }
  return result;
}

export function buildTree(input: Input, mode: Mode): TreeNode[] {
  const markers = input.markers ?? [];
  const compare = compareBranches.bind(null, new Map(input.hosts.map((h,i)=>[h.serverId,i])));
  const hosts = new Map(input.hosts.map(h => [h.serverId, h.label]));
  const projects = new Map(input.projects.map(g => [g.key, g]));
  const workspaceProject = new Map<string, Section>();
  const visibleHosts = new Set(input.workspaces.flatMap(g => g.items.map(w => w.hostId)));
  const links = new Map<string, { project: ProjectRef; provider: string; name: string }>();
  if (mode !== "recent") {
    for (const group of input.projects) {
      for (const project of group.items) {
        const link = projectLinks.find(l => l.hostId === project.hostId && l.projectId === project.id);
        if (!link || isSuppressed(markers,project,link.provider)) continue;
        links.set(project.key, { project, provider: link.provider, name: group.title || link.name });
        visibleHosts.add(project.hostId);
      }
    }
  }
  const multipleHosts = visibleHosts.size > 1;
  const showProjectHost = multipleHosts && mode === "project";
  const loose: TreeNode[] = [];
  const occupied = new Set(input.byWorkspace.map(g => g.key));
  for (const group of input.workspaces) {
    const project = projects.get(group.key);
    const name = project?.title || group.title || "未分项目";
    for (const workspace of group.items) {
      if (project && isSuppressed(markers,project.items[0])) continue;
      const host = hosts.get(workspace.hostId) || workspace.hostId;
      workspaceProject.set(workspace.key, {
        kind: "project", id: group.key, project: project?.items[0],
        label: showProjectHost ? name + " · " + host : name,
      });
      if (!occupied.has(workspace.key)) {
        loose.push({ kind: "workspace", key: workspace.key, ref: workspace, host: multipleHosts ? host : "" });
      }
    }
  }

  const workspaces = indexGroups(input.byWorkspace);
  const providers = indexGroups(input.byProvider);
  const nativeProjects = indexGroups(input.byNativeProject);
  const assignments=indexGroups(input.byAssignment ?? []);
  const aliases=new Map<string,string>();
  for(const a of input.agents) {
    const name=nativeProjects.get(a.key);
    const ref=workspaceProject.get(workspaces.get(a.key)!)?.project;
    if(ref && providers.get(a.key)==="codex" && name && name!=="随便聊") aliases.set(ref.key,name);
  }
  const result: TreeNode[] = [];
  const groups = new Map<string, Extract<TreeNode, { children: TreeNode[] }>>();
  function append(path: Section[], row?: TreeNode) {
    let children = result;
    const keys: string[] = [mode];
    for (const section of path) {
      keys.push(section.id);
      const key = JSON.stringify(keys);
      let group = groups.get(key);
      if (!group) {
        group = { ...section, key, count: 0, children: [] };
        if (section.project) group.targets = [section.project];
        groups.set(key, group);
        children.push(group);
      } else if (group.project?.key !== section.project?.key) {
        // A native group may span multiple unrelated Paseo directories.
        const ref = section.project;
        if (ref && !group.targets?.some(p => p.key === ref.key)) (group.targets ??= []).push(ref);
        group.project = undefined;
      }
      if (row?.kind === "agent") group.count++;
      children = group.children;
    }
    if(row) children.push(row);
  }

  function branch(hostId: string, id: string): Section[] {
    const provider: Section = { kind: "provider", id, label: providerNames[id] || id, hostId };
    const host: Section = { kind: "host", id: hostId, label: hosts.get(hostId) || hostId };
    if (mode === "host") return [host, provider];
    if (mode === "provider" && multipleHosts) return [provider, host];
    return [provider];
  }

  function chat(hostId:string): Section {
    return {kind:"project",hostId,casual:true,id:JSON.stringify(["chat",hostId]),
      label:showProjectHost ? "随便聊 · "+(hosts.get(hostId)||hostId) : "随便聊"};
  }
  const emptyChats=new Set(input.hosts.filter(h=>h.status==="online" && visibleHosts.has(h.serverId))
    .map(h=>h.serverId));

  // Keep the SDK's lastActivityAt order inside each project and in the recent view.
  for (const ref of input.agents) {
    const original = workspaceProject.get(workspaces.get(ref.key)!);
    if (!original) continue;
    const id = providers.get(ref.key)!;
    if (original.project && links.get(original.project.key)?.provider === id) links.delete(original.project.key);
    if (isSuppressed(markers,ref) || (original.project && isSuppressed(markers,original.project,id))) continue;
    const assigned=assignments.get(ref.key);
    const target=assigned && id==="codex" && nativeProjects.get(ref.key)==="随便聊"
      ? input.projects.find(p=>p.items[0]?.hostId===ref.hostId && p.items[0].id===assigned) : undefined;
    const linked=target?.items[0];
    if(linked) {
      if(isSuppressed(markers,linked,id)) continue;
      links.delete(linked.key);
    }
    const native=linked ? aliases.get(linked.key) : nativeProjects.get(ref.key);
    const isChat=id==="codex" && native==="随便聊";
    if(isChat) emptyChats.delete(ref.hostId);
    const name=native || target?.title || linked?.id;
    // Doubao project labels share one working directory. Its menu acts on every chat there.
    const projectRef=native && id==="doubao" ? undefined : linked ?? original.project;
    const project:Section = isChat ? { ...original,...chat(ref.hostId) } : name ? {
      kind:"project",project:projectRef, id:native ? JSON.stringify(["native",ref.hostId,native]) : target!.key,
      label:showProjectHost ? name+" · "+(hosts.get(ref.hostId)||ref.hostId) : name,
    } : original;
    const path = mode === "recent" || (mode === "project" && isChat) ? [] : branch(ref.hostId, id);
    if (mode === "project") path.unshift({...project,hostId:ref.hostId});
    else if (mode !== "recent") path.push({...project,hostId:ref.hostId,provider:id});
    append(path, { kind: "agent", key: ref.key, ref, provider: id, linked:!!linked });
  }
  if(mode!=="recent") for(const hostId of emptyChats) {
    const section=chat(hostId);
    append(mode==="project" ? [section] : [...branch(hostId,"codex"),section]);
  }
  for (const { project, provider, name } of links.values()) {
    const host = hosts.get(project.hostId) || project.hostId;
    append(mode === "project" ? [] : branch(project.hostId, provider), {
      kind: "projectLink", key: "link:" + project.key, project, provider:mode==="project" ? undefined : provider, count: 0,
      label: showProjectHost ? name + " · " + host : name,
    });
  }
  if (mode === "provider") {
    result.sort(compare);
    if (multipleHosts) {
      for (const group of result) {
        if (group.kind === "provider") group.children.sort(compare);
      }
    }
  }
  if (loose.length) {
    result.push({
      kind: "other", id: "loose", key: mode + ":loose", label: "其他工作区",
      children: loose, count: loose.length,
    });
  }
  return result;
}
