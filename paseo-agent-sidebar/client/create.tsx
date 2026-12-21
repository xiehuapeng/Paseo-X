import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  getPaseoClient, useAgents, useHosts, usePaseo, useProject, useProjects, useWorkspace, useWorkspaces,
  type PluginSidebarViewProps, type ProjectRef, type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { providerNames, type TreeNode, type Scope } from "./grouping";
import { projectLinks } from "./project-links";

type Props = Pick<PluginSidebarViewProps, "layout" | "theme" | "navigation"> & {
  node: TreeNode;
  markers: readonly Scope[];
  onClose(): void;
};
type Target = ProjectRef | WorkspaceRef;
type Catalog = Awaited<ReturnType<ReturnType<typeof getPaseoClient>["providers"]["snapshot"]>>["entries"];

function only(values: Set<string>) {
  return values.size === 1 ? [...values][0] : "";
}

export function creationScope(node: TreeNode) {
  const hosts = new Set<string>(), providers = new Set<string>(), agents = new Set<string>();
  function visit(row: TreeNode) {
    if ("children" in row) return row.children.forEach(visit);
    if (row.kind === "projectLink") {
      hosts.add(row.project.hostId);
      const link = projectLinks.find(p => p.hostId === row.project.hostId && p.projectId === row.project.id);
      if (link) providers.add(link.provider);
    } else {
      hosts.add(row.ref.hostId);
      if (row.kind === "agent") {
        providers.add(row.provider);
        if (!row.linked) agents.add(row.ref.key);
      }
    }
  }
  visit(node);
  return { host: only(hosts), provider: only(providers), agents };
}

export function initialDestination(node: TreeNode, workspaces: readonly { key: string }[],
  occupied: readonly { key: string; items: readonly WorkspaceRef[] }[]) {
  if (node.kind === "workspace") return node.ref.key;
  if (node.kind === "projectLink" || (node.kind==="project" && node.project && !workspaces.length)) {
    const project=node.project!;
    const existing = occupied.find(g => g.key === project.key);
    return existing ? only(new Set(existing.items.map(w => w.key))) : project.key;
  }
  return node.kind === "project" && workspaces.length === 1 ? workspaces[0].key : "";
}

export function creationLabels(provider: string, aliases: readonly { key: string }[]) {
  const labels = aliases.length === 1 ? { nativeProject: aliases[0].key } : undefined;
  if (provider !== "codex") return labels;
  return { ...labels, codexPlacement: labels?.nativeProject === "随便聊" ? "casual" : "project" };
}

export function modelChoices(entry: Catalog[number] | undefined, model: string) {
  const models = entry?.models?.filter(m => m.isSelectable !== false) ?? [];
  const defaults = models.find(m => m.isDefault)?.id;
  const options = models.map((m): [string, string] => [m.id, m.label]);
  // The SDK requires provider/model even when Muse.ai only supports its own default.
  if (!defaults && !models.some(m => m.id === "default")) options.unshift(["default", "默认模型"]);
  return { options, picked: models.find(m => m.id === model)?.id || defaults || "default" };
}

function WorkspacePath({ target }: { target: WorkspaceRef }) {
  return useWorkspace(target, w => w.directory);
}

function ProjectPath({ target }: { target: ProjectRef }) {
  return useProject(target, p => p.rootPath);
}

export function CreateSession({ node, markers, layout, theme, navigation, onClose }: Props) {
  const paseo = usePaseo();
  const hosts = useHosts().filter(h => h.status === "online");
  const [scope] = useState(() => creationScope(node));
  const [host, setHost] = useState(scope.host);
  const online = hosts.some(h => h.serverId === host);
  const occupied = useWorkspaces({ hosts: [host], groupBy: w => w.project?.key ?? [] });
  const groups = useAgents({ where: a => scope.agents.has(a.ref.key), groupBy: a => a.workspace.key });
  const [destination, setDestination] = useState(() => initialDestination(node, groups, occupied));
  const [provider, setProvider] = useState(scope.provider);
  const [model, setModel] = useState("");
  const [expanded, setExpanded] = useState(!host ? "主机" : !destination ? "工作区" : "");
  const [catalog, setCatalog] = useState<Catalog>();
  const [reload, setReload] = useState(0);
  const [failure, setFailure] = useState("");
  const [pending, setPending] = useState(false);
  const [created, setCreated] = useState("");

  const trashed = new Set(markers.filter(m=>m.kind==="project" && m.hostId===host && m.bucket==="trash").map(m=>m.id));
  const workspaces = useWorkspaces({
    hosts: [host], where: w => !w.background && !w.archivingAt && (w.projectId===null||!trashed.has(w.projectId)), orderBy: "projectDisplayName",
    groupBy: w => ({ key: w.ref.key, title: [w.projectDisplayName, w.title || w.name]
      .filter((x, i, all) => x && all.indexOf(x) === i).join(" · ") }),
  });
  const empty = useProjects({
    hosts: [host], where: p => !trashed.has(p.ref.id) && !occupied.some(g => g.key === p.ref.key),
    groupBy: p => ({ key: p.ref.key, title: p.displayName }),
  });
  const choices = [...workspaces, ...empty].map(g => ({ ref: g.items[0], label: g.title || g.items[0].id }));
  const target: Target | undefined = choices.find(d => d.ref.key === destination)?.ref;
  const aliases = useAgents({
    where: a => a.provider === provider && a.workspace.key === destination && scope.agents.has(a.ref.key),
    groupBy: a => a.labels.nativeProject || [],
  });
  useEffect(() => {
    setCatalog(undefined);
    if (!online) return;
    let active = true;
    async function load() {
      const { entries } = await getPaseoClient(host).providers.waitForReady();
      if (active) setCatalog(entries.filter(p => p.enabled && p.status === "ready"));
    }
    load().catch(() => { if (active) setFailure("无法读取此主机的 Agent，请重新选择主机。"); });
    return () => { active = false; };
  }, [host, online, reload]);
  const selected = catalog?.find(p => p.provider === provider);
  const { options, picked } = modelChoices(selected, model);
  const [agent] = useAgents({ hosts: [host], where: a => a.id === created });
  useEffect(() => {
    if (agent) {
      navigation.openAgent(agent);
      onClose();
    }
  }, [agent, navigation, onClose]);

  async function create() {
    if (!target || !selected || !online || pending) return;
    setPending(true);
    setFailure("");
    try {
      const workspace = target.kind === "workspace" ? paseo.workspaces.ref(target)
        : await paseo.projects.ref(target).createWorkspace();
      const result = await workspace.agents.create({
        config: { provider: provider + "/" + picked },
        labels: creationLabels(provider, aliases),
      });
      setCreated(result.id);
    } catch (error) {
      setPending(false);
      setFailure(error instanceof Error ? error.message : "创建失败，请检查主机连接。");
    }
  }

  const c = theme.colors;
  const fontSize = theme.fontSize?.sm ?? 12;
  const minHeight = layout.compact ? 44 : 34;
  function choice(title: string, value: string, options: [string, string][], set: (id: string) => void) {
    const open = expanded === title;
    return <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} disabled={pending}
        onPress={() => setExpanded(open ? "" : title)}
        style={{ minHeight, flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ color: c.foregroundMuted, fontSize }}>{title}</Text>
        <Text numberOfLines={2} style={{ flex: 1, textAlign: "right", color: c.foreground, fontSize }}>
          {options.find(([key]) => key === value)?.[1] || "请选择"}
        </Text>
        <Icon name={open ? "ChevronUp" : "ChevronDown"} size={13} color={c.foregroundMuted} />
      </Pressable>
      {open && options.map(([key, name]) => <Pressable key={key} accessibilityRole="button"
        accessibilityState={{ selected: key === value }} disabled={pending}
        onPress={() => { setExpanded(""); setFailure(""); set(key); }}
        style={({ pressed }) => ({
          minHeight, paddingHorizontal: 10, justifyContent: "center", borderRadius: 6,
          backgroundColor: pressed || key === value ? c.surface2 : c.surface1,
        })}>
        <Text style={{ color: c.foreground, fontSize }}>{name}</Text>
      </Pressable>)}
    </View>;
  }
  const disabled = !target || !online || !selected || pending;
  return <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }} contentContainerStyle={{ padding: 12, gap: 6 }}>
    <Pressable accessibilityRole="button" onPress={onClose} disabled={pending && !created}
      style={{ minHeight, flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Icon name="ArrowLeft" size={16} color={c.foreground} />
      <Text style={{ fontSize: fontSize + 1, fontWeight: "600", color: c.foreground }}>新建会话</Text>
    </Pressable>
    {choice("主机", host, hosts.map(h => [h.serverId, h.label]), id => {
      if (host !== id) {
        setHost(id); setCatalog(undefined); setDestination(""); setModel("");
      } else if (!catalog) setReload(n => n + 1);
      setExpanded("工作区");
    })}
    {online && choice("工作区", destination, choices.map(d => [d.ref.key, d.label]), setDestination)}
    {target && <Text selectable style={{ fontSize: fontSize - 1, color: c.foregroundMuted }}>
      {target.kind === "workspace" ? <WorkspacePath target={target} /> : <ProjectPath target={target} />}
    </Text>}
    {online && catalog && choice("Agent", provider, catalog.map(p => [p.provider, providerNames[p.provider] || p.label || p.provider]),
      id => { setProvider(id); setModel(""); })}
    {online && selected && choice("模型", picked, options, setModel)}
    {online && !catalog && !failure && <Text style={{ color: c.foregroundMuted, fontSize }}>正在读取 Agent…</Text>}
    {!!failure && <Text style={{ fontSize, color: c.statusDanger }}>{failure}</Text>}
    <Pressable accessibilityRole="button" onPress={create} disabled={disabled} accessibilityState={{ disabled }}
      style={({ pressed }) => ({
        minHeight, marginTop: 10, alignItems: "center", justifyContent: "center", borderRadius: 7,
        backgroundColor: disabled ? c.surface2 : c.accent, opacity: pressed ? 0.8 : 1,
      })}>
      <Text style={{ fontSize, color: disabled ? c.foregroundMuted : c.accentForeground, fontWeight: "600" }}>
        {created ? "已创建，正在打开…" : pending ? "正在创建…" : "新建"}
      </Text>
    </Pressable>
  </ScrollView>;
}
