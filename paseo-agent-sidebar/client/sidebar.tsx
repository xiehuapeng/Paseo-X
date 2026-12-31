import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View, type FlatList as NativeList } from "react-native";
import { defineSettings, type PluginAgentSnapshot } from "@getpaseo/plugin";
import {
  useAgent, useAgents, useHosts, useProject, useProjects, useSettings, useRpc, useWorkspace, useWorkspaces,
  type AgentRef, type PluginSidebarViewProps, type WorkspaceRef, type ProjectRef,
} from "@getpaseo/plugin/client";
import { FlatList, Icon, ProjectIcon, ProviderIcon, ScrollView } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import { assignmentGroup, buildTree, modes, nativeProjectGroup, providerGroup, type Mode, type TreeNode, type Scope } from "./grouping";
import { CreateSession } from "./create";
import { SortList, useOrder } from "./sort";
import { quotaView } from "../shared/quota";
import { QuotaPanel } from "./quota";
import { ManagePanel } from "./manage";
import { contextMenu } from "./web";
import { SyncSummary, type ManualSync } from "./sync";
import { syncMaxAge, type CodexActivity, type CodexChecks, type DoubaoGaps, type Health } from "../shared/sync";
import { casual, emptyProjectArchive, syncNow, view, type Target } from "../shared/manage";

const preferences = defineSettings({
  id: "session-layout", version: 1, scope: "device",
  schema: z.object({
    mode: z.enum(["provider", "project", "host", "recent"]).default("provider"),
    collapsed: z.array(z.string()).default([]),
  }),
});

type SessionCheck = CodexChecks[string] | "partial" | DoubaoGaps[string];
type Shelf = {items:Scope[];sync?:Health;codexActivity?:CodexActivity};

// The SDK's default activity includes title and label edits. Never mask a newer live turn.
function verifiedActivity(a:PluginAgentSnapshot, host?:Shelf) {
  const checked=host?.sync?.lastSuccess;
  if((a.provider!=="codex" && a.provider!=="agydesktop") || !checked || a.status==="running" || a.status==="initializing" ||
      Date.parse(a.updatedAt)>checked*1000) return;
  return host.codexActivity?.[a.id];
}

function useShelf(hosts:readonly {serverId:string;status:string}[], refresh:number) {
  const request=useRpc(view);
  const invoke=useRpc(syncNow);
  const online=hosts.filter(h=>h.status==="online").map(h=>h.serverId).sort().join(",");
  const [byHost,setByHost]=useState<Record<string,Shelf>>({});
  const [checks,setChecks]=useState<Record<string,Record<string,SessionCheck>>>({});
  const [errors,setErrors]=useState<Record<string,boolean>>({});
  const [manual,setManual]=useState<Record<string,ManualSync>>({});
  const pending=useRef(new Map<string,ReturnType<typeof setTimeout>>()).current;
  const refreshHost=useRef<(id:string,verified:boolean)=>void>(()=>{});
  useEffect(()=>{
    const ids=online.split(",").filter(Boolean);
    const reads=new Map<string,symbol>();
    const expiry=new Map<string,ReturnType<typeof setTimeout>>();
    for(const [id,timer] of pending) if(!ids.includes(id)) {
      clearTimeout(timer);
      pending.delete(id);
      setManual(old=>{const next={...old};delete next[id];return next;});
    }
    setChecks({});
    function clear(hostId:string) {
      clearTimeout(expiry.get(hostId));
      setChecks(old=>({...old,[hostId]:{}}));
    }
    async function read(hostId:string,verified=true) {
      const cycle=Symbol();
      reads.set(hostId,cycle);
      try {
        const result=await request({hostId});
        if (reads.get(hostId)!==cycle || pending.has(hostId)) return;
        const {codexChecks,doubaoPartial,doubaoGaps,...snapshot}=result;
        setByHost(old=>({...old,[hostId]:snapshot}));
        setErrors(old=>({...old,[hostId]:false}));
        const remaining=((snapshot.sync?.lastSuccess??0)+syncMaxAge)*1000-Date.now();
        if(!verified || !codexChecks || remaining<=0) return clear(hostId);
        clearTimeout(expiry.get(hostId));
        expiry.set(hostId,setTimeout(()=>clear(hostId),remaining));
        // Older clients still receive the supported "review" badge over RPC.
        const badges:Record<string,SessionCheck>={...codexChecks};
        for(const id of doubaoPartial??[]) if(badges[id]==="review") badges[id]="partial";
        for(const [id,gap] of Object.entries(doubaoGaps??{})) {
          if(codexChecks[id]==="review" && (gap.noQuestion || gap.noReply)) badges[id]=gap;
        }
        setChecks(old=>({...old,[hostId]:badges}));
      } catch {
        if(reads.get(hostId)!==cycle || pending.has(hostId)) return;
        clear(hostId);
        setErrors(old=>({...old,[hostId]:true}));
      }
    }
    refreshHost.current=(id,verified)=>{if(ids.includes(id)) void read(id,verified);};
    function update(){
      if(!pending.size) setManual({});
      for(const id of ids) if(!pending.has(id)) void read(id);
    }
    update();
    const timer=setInterval(update,90000);
    return ()=>{reads.clear();clearInterval(timer);for(const timeout of expiry.values()) clearTimeout(timeout);};
  },[online,refresh]);
  useEffect(()=>()=>{for(const timer of pending.values()) clearTimeout(timer);pending.clear();},[]);

  async function run(hostId:string) {
    const timer=setTimeout(()=>finish("timeout"),90000);
    pending.set(hostId,timer);
    function finish(state:ManualSync) {
      if(pending.get(hostId)!==timer) return;
      clearTimeout(timer);
      pending.delete(hostId);
      setManual(old=>({...old,[hostId]:state}));
      refreshHost.current(hostId,state==="done");
    }
    try {
      let result=await invoke({hostId});
      while(result.state==="pending") {
        if(pending.get(hostId)!==timer) return;
        // Omitting the ID starts a new cycle. Follow only this host's original request.
        result=await invoke({hostId,requestId:result.requestId});
      }
      finish(result.state);
    } catch {finish("failed");}
  }
  function syncAll() {
    if(pending.size || !online) return;
    const ids=online.split(",");
    setManual(Object.fromEntries(ids.map(id=>[id,"pending"])));
    setChecks({});
    for(const id of ids) void run(id);
  }
  const markers=useMemo(()=>Object.values(byHost).flatMap(h=>h.items),[byHost]);
  return {markers,byHost,errors,checks,manual,syncAll};
}

type Row = { node: TreeNode; depth: number };

function visibleRows(tree: TreeNode[], closed: Set<string>) {
  const rows: Row[] = [];
  function visit(nodes: TreeNode[], depth: number) {
    for (const node of nodes) {
      rows.push({ node, depth });
      if ("children" in node && !closed.has(node.key)) visit(node.children, depth + 1);
    }
  }
  visit(tree, 0);
  return rows;
}

function activityTime(value: string) {
  const time = new Date(value);
  const today = new Date();
  if (time.toDateString() === today.toDateString()) {
    return String(time.getHours()).padStart(2, "0") + ":" + String(time.getMinutes()).padStart(2, "0");
  }
  const year = time.getFullYear() === today.getFullYear() ? "" : time.getFullYear() + "/";
  return year + (time.getMonth() + 1) + "/" + time.getDate();
}

function Session({ agent, theme, recent, linked, codexCheck, shelf }: {
  shelf?:Shelf;
  linked?: boolean;
  codexCheck?: SessionCheck;
  agent: AgentRef; theme: PluginSidebarViewProps["theme"]; recent: boolean;
}) {
  const item = useAgent(agent, a => ({
    name: a.title?.trim() || (a.labels.nativeProject==="随便聊" ? "新会话" : "") || a.cwd.split(/[\\/]/).filter(Boolean).pop() || "未命名会话",
    provider: a.provider, origin:a.labels.originAgent, status: a.status, attention: a.attentionReason,
    flagged: a.requiresAttention || (a.provider==="museai" && !!a.metadata.museUnread),
    activity:verifiedActivity(a,shelf), when:a.lastActivityAt,
    nativeSync: a.provider==="codex" || a.provider==="doubao" || a.provider==="agydesktop" ? codexCheck : a.labels.nativeSync,
  }));
  if (!item) return null;
  const c = theme.colors;
  const dot = item.status === "error" ? [c.statusDanger,"运行出错"]
    : item.attention === "permission" ? [c.statusWarning,"等待授权"]
    : item.status === "running" || item.status === "initializing" ? [c.statusSuccess,"正在运行或初始化"]
    : item.flagged ? [c.accent,"有待查看的更新"] : null;
  const size = theme.fontSize?.sm ?? 12;
  const gap = item.provider==="doubao" && typeof item.nativeSync==="object" ? item.nativeSync : null;
  const sync = item.status === "running" || item.status === "initializing" ? null
    : gap ? gap.noQuestion && gap.noReply ? "仅问 "+gap.noReply+" · 仅答 "+gap.noQuestion
      : gap.noQuestion ? "仅回复 "+gap.noQuestion : "仅提问 "+gap.noReply
    : item.nativeSync === "matched" && item.status !== "error" ? "✓"
    : item.nativeSync === "busy" ? "占用中"
    : item.nativeSync === "settling" || item.nativeSync === "pending" ? "待刷新"
    : item.nativeSync === "retry" ? "历史同步失败，待重试"
    : item.nativeSync === "partial" ? "原文不全"
    : item.nativeSync === "review" ? "待核对" : null;
  return <>
    {(recent || (item.origin && item.origin!==item.provider)) && <ProviderIcon provider={item.provider} hostId={agent.hostId} size={14} color={c.foreground} />}
    <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: size }}>{item.name}</Text>
    {linked && <View accessible accessibilityLabel="已归入项目，仍使用原目录"><Icon name="Link2" size={13} color={c.foregroundMuted}/></View>}
    {sync && <Text accessibilityLabel={sync === "✓"
      ? item.provider==="agydesktop" ? "用户消息序列和最近一轮的最终答复一致"
        : item.provider==="codex" || item.provider==="doubao" ? "用户消息和已完成轮次的最终答复一致" : "最近核对的用户消息序列一致"
      : gap?.scheduled ? "含定时任务，"+sync : sync}
      style={{ color: sync === "✓" ? c.statusSuccess : c.statusWarning, fontSize: size - 1 }}>{sync}</Text>}
    {dot && (item.status === "error" ? <Text style={{color:dot[0],fontSize:size-1}}>{dot[1]}</Text>
      : <View accessible accessibilityLabel={dot[1]} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dot[0] }} />)}
    {recent && <Text style={{ color: c.foregroundMuted, fontSize: size - 1 }}
      accessibilityLabel={item.activity && "最后提问 "+activityTime(item.activity.lastUserMessageAt)+"，最后活动 "+activityTime(item.activity.lastActivityAt)}>
      {activityTime(item.activity?.lastActivityAt??item.when)}
    </Text>}
  </>;
}

function Workspace({ workspace, host, theme }: {
  workspace: WorkspaceRef; host: string; theme: PluginSidebarViewProps["theme"];
}) {
  const name = useWorkspace(workspace, w => w.title || w.name);
  return <>
    <Icon name="Folder" size={14} color={theme.colors.foregroundMuted} />
    <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize?.sm ?? 12 }}>
      {name}{host ? " · " + host : ""}
    </Text>
  </>;
}

const visibleAgent = (a: PluginAgentSnapshot) => !a.background;

function ProjectChoice({project, theme, onPress}:{
  project: ProjectRef; theme: PluginSidebarViewProps["theme"]; onPress():void;
}) {
  const path = useProject(project, p => p.rootPath);
  return <Pressable onPress={onPress} accessibilityRole="button" style={{padding:10, borderRadius:6, backgroundColor:theme.colors.surface1}}>
    <Text style={{color:theme.colors.foreground,fontSize:theme.fontSize?.sm ?? 12}}>{path}</Text>
  </Pressable>;
}

export function SessionSidebar({ theme, layout, active, navigation }: PluginSidebarViewProps) {
  const [sorting,setSorting]=useState(false);
  const list=useRef<NativeList<Row>>(null);
  const scroll=useRef(0);
  const viewport=useRef(0);
  const restore=useRef(false);
  const [quota,setQuota]=useState(false);
  const [createNode,setCreateNode] = useState<TreeNode|null>(null);
  const [target,setTarget] = useState<Target|"archives"|null>(null);
  const [choose,setChoose] = useState<{projects:ProjectRef[];provider?:string}>();
  const [refresh,setRefresh]=useState(0);
  const newChat=useRpc(casual);
  const wake=useRpc(quotaView);
  useEffect(()=>{ void wake({action:"wake"}).catch(()=>{}); },[]);
  const [pending,setPending]=useState<{hostId:string;id?:string}>();
  const [failure,setFailure]=useState("");
  const [created]=useAgents({where:a=>a.id===pending?.id && a.hostId===pending?.hostId});
  useEffect(()=>{
    if(!created) return;
    setPending(undefined);
    navigation.openAgent(created);
  },[created,navigation]);
  async function startChat(hostId:string,key:string) {
    if(pending) return;
    setFailure("");
    setPending({hostId});
    if(closed.has(key)) toggle(key);
    try {
      const {id}=await newChat({hostId});
      setPending({hostId,id});
    } catch(e) {
      setPending(undefined);
      setFailure(e instanceof Error ? e.message : "新建失败，请核对主机连接。");
    }
  }
  const archive = useSettings(emptyProjectArchive);
  const shortcuts = archive.status === "ready" ? archive.values.items : [];
  const hosts = useHosts();
  const {markers,byHost,errors,checks,manual,syncAll}=useShelf(hosts,refresh);
  const projects = useProjects({ groupBy: p => ({ key: p.ref.key, title: p.displayName }) });
  const workspaces = useWorkspaces({
    where: w => !w.background && !w.archivingAt,
    groupBy: w => ({ key: w.project?.key ?? w.hostId, title: w.projectDisplayName ?? "无项目" }),
  });
  const activity=(a:PluginAgentSnapshot)=>verifiedActivity(a,byHost[a.hostId])?.lastActivityAt??a.lastActivityAt;
  const agents = useAgents({ where: visibleAgent, orderBy: (a,b)=>activity(b).localeCompare(activity(a)) });
  const byWorkspace = useAgents({ where: visibleAgent, groupBy: a => a.workspace.key });
  const byProvider = useAgents({ where: visibleAgent, groupBy: providerGroup });
  const byNativeProject = useAgents({ where: visibleAgent, groupBy: nativeProjectGroup });
  const byAssignment = useAgents({where:visibleAgent,groupBy:assignmentGroup});
  const settings = useSettings(preferences);
  const options = settings.status === "ready" ? settings.values : preferences.schema.parse({});
  const { mode, collapsed } = options;
  const tree = useMemo(() => buildTree({
    markers, hosts, projects, workspaces, agents, byWorkspace, byProvider, byNativeProject, byAssignment,
  }, mode), [markers,hosts, projects, workspaces, agents, byWorkspace, byProvider, byNativeProject, byAssignment, mode]);
  const order=useOrder(tree,mode,settings.status==="ready");
  const closed = new Set(collapsed);
  const hidden = new Set(shortcuts.map(x => x.hostId+"/"+x.id));
  const rows = visibleRows(order.tree, closed).filter(({node}) => node.kind !== "projectLink" ||
    !hidden.has(node.project.hostId+"/"+node.project.id));
  const c = theme.colors;
  const size = theme.fontSize?.sm ?? 12;
  const height = layout.compact ? 44 : 30;
  const hit = layout.compact ? 40 : 25;
  function finishSort() {
    restore.current=order.fixed;
    setSorting(false);
  }
  if (createNode) return <CreateSession {...{layout,theme,navigation}} node={createNode} markers={markers} onClose={()=>setCreateNode(null)} />;
  if (quota) return <QuotaPanel theme={theme} close={()=>setQuota(false)}/>;
  if (target) return <ManagePanel {...{target,layout,theme,markers}} onClose={()=>{setTarget(null);setRefresh(x=>x+1)}}
    shortcuts={projects.flatMap(g=>g.items.filter(p=>hidden.has(p.hostId+"/"+p.id)).map(p=>({
      hostId:p.hostId,id:p.id,name:g.title || p.id,
    })))}
    toggleShortcut={async (hostId,id,add)=>{
      if (archive.status!=="ready") throw Error("项目设置尚未就绪");
      const items=shortcuts.filter(s=>s.hostId!==hostId || s.id!==id);
      if (add) items.push({hostId,id});
      if (!await archive.save({items},archive.revision)) throw Error("设置已变化，请重新读取。");
    }}/>
  if (choose) return <ScrollView style={{flex:1,backgroundColor:c.surface0}} contentContainerStyle={{padding:10,gap:8}}>
    <Pressable accessibilityRole="button" onPress={()=>setChoose(undefined)} style={{minHeight:height,flexDirection:"row",alignItems:"center",gap:6}}>
      <Icon name="ArrowLeft" size={15} color={c.foreground}/>
      <Text style={{fontSize:size,color:c.foreground}}>选择要管理的项目目录</Text>
    </Pressable>
    {choose.projects.map(p=><ProjectChoice key={p.key} project={p} theme={theme} onPress={()=>{setTarget({...p,provider:choose.provider});setChoose(undefined)}}/>)}
  </ScrollView>;

  function action(label:string, icon:string, onPress:()=>void) {
    return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({pressed})=>({alignItems:"center",justifyContent:"center",width:hit,minHeight:height,
        borderRadius:6,backgroundColor:pressed?c.surface2:undefined})}>
      <Icon name={icon} size={layout.compact ? 18 : 15} color={c.foregroundMuted}/>
    </Pressable>;
  }
  function save(next: typeof options) {
    if (settings.status === "ready") void settings.save(next, settings.revision);
  }
  function toggle(key: string) {
    const next = new Set(closed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    save({ mode, collapsed: Array.from(next) });
  }

  function render({ item: { node, depth } }: { item: Row }) {
    const folder = "children" in node;
    const expanded = !closed.has(node.key);
    const selected = node.kind === "agent" ? active.agent?.key === node.key
      : node.kind === "workspace" && active.workspace?.key === node.key;
    const chatHost=node.kind==="project" && node.casual ? node.hostId : undefined;
    const more = node.kind==="agent" ? ()=>setTarget(node.ref)
      : node.kind==="project" && node.targets && (chatHost || node.targets.length>1) ? ()=>setChoose({projects:node.targets!,provider:node.provider})
      : (node.kind==="project" || node.kind==="projectLink") && node.project ? ()=>setTarget({...node.project!,provider:node.provider}) : null;
    return <View style={{flexDirection:"row", alignItems:"center", marginTop:sorting ? 0 : folder && depth===0 ? 5:1,
      backgroundColor:selected?c.surface2:c.surface0,borderRadius:6}}>
    <Pressable
      accessibilityRole="button"
      accessibilityState={folder ? { expanded } : { selected }}
      disabled={sorting && !folder}
      {...contextMenu(!sorting && node.kind==="agent" ? more : null)}
      onLongPress={sorting ? undefined : more ?? undefined}
      onPress={() => {
        if (node.kind === "agent") navigation.openAgent(node.ref);
        else if (node.kind === "workspace") navigation.openWorkspace(node.ref);
        else if (node.kind === "projectLink") navigation.openProject(node.project);
        else toggle(node.key);
      }}
      style={({ pressed }) => ({
        flexDirection: "row", alignItems: "center", gap: 6,
        flex:1, minWidth:0, paddingLeft: 7 + depth * 10 + (folder ? 0 : depth ? 10 : 0), paddingRight: 4,
        minHeight: height, borderRadius: 6,
        backgroundColor: pressed || selected ? c.surface2 : c.surface0,
      })}
    >
      {node.kind === "agent" ? <Session linked={node.linked} agent={node.ref} recent={mode === "recent"} theme={theme}
          shelf={byHost[node.ref.hostId]} codexCheck={checks[node.ref.hostId]?.[node.ref.id]} />
        : node.kind === "workspace" ? <Workspace workspace={node.ref} host={node.host} theme={theme} />
        : <>
          {folder && <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={12} color={c.foregroundMuted} />}
          {node.kind === "provider" ? <ProviderIcon provider={node.id} hostId={node.hostId} size={15} color={c.foreground} />
            : chatHost ? <Icon name="MessageSquare" size={15} color={c.foregroundMuted}/>
            : node.project ? <ProjectIcon project={node.project} size={14} displayName={node.label} />
            : <Icon name={node.kind === "host" ? "Monitor" : "Folder"} size={14} color={c.foregroundMuted} />}
          <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: size, fontWeight: depth ? "500" : "600" }}>
            {node.label}
          </Text>
          {(node.kind==="host" || node.kind==="provider" && mode!=="project") &&
            <Text style={{ color: c.foregroundMuted, fontSize: size - 1 }}>{node.count}</Text>}
        </>}
    </Pressable>
    {!sorting && (chatHost ? action("新建随便聊",pending?.hostId===chatHost?"Clock":"Plus",()=>startChat(chatHost,node.key))
      : node.kind!=="agent" && node.kind!=="other" && action("新建会话","Plus",()=>setCreateNode(node)))}
    {!sorting && more && action(node.kind==="agent"?"管理会话":"管理项目","Ellipsis",more)}
    </View>;
  }

  return <View style={{ flex: 1, minHeight: 0, backgroundColor: c.surface0 }}>
    <View accessibilityRole="tablist" style={{
      flexDirection: "row", alignItems: "center", padding: 3, marginHorizontal: 8, marginVertical: 6,
      borderRadius: 9, backgroundColor: c.surface1,
    }}>
      {sorting ? <>
        {["固定顺序","按活动时间"].map((label,i)=><Pressable key={label} accessibilityRole="tab"
          accessibilityState={{selected:order.fixed===(i===0)}} disabled={order.saving}
          onPress={()=>{restore.current=i===1 && order.fixed;order.setFixed(i===0);}}
          style={{flex:1,minHeight:height,alignItems:"center",justifyContent:"center",borderRadius:6,
            backgroundColor:order.fixed===(i===0)?c.surface2:c.surface1}}>
          <Text style={{fontSize:size,color:c.foreground,fontWeight:order.fixed===(i===0)?"600":"400"}}>{label}</Text>
        </Pressable>)}
        <Pressable accessibilityRole="button" onPress={finishSort}
          style={{minHeight:height,justifyContent:"center",paddingHorizontal:12}}>
          <Text style={{fontSize:size,fontWeight:"600",color:c.accent}}>完成</Text>
        </Pressable>
      </> : <>
      {(Object.keys(modes) as Mode[]).map(id => <Pressable
        key={id} accessibilityRole="tab" accessibilityState={{ selected: mode === id }}
        onPress={() => {if(mode!==id)scroll.current=0;save({ mode: id, collapsed });}}
        style={({ pressed }) => ({
          flex: id === "provider" ? 1.55 : 1, minHeight: height, alignItems: "center", justifyContent: "center",
          borderRadius: 6, backgroundColor: mode === id || pressed ? c.surface2 : c.surface1,
        })}
      >
        <Text numberOfLines={1} style={{
          fontSize: size, fontWeight: mode === id ? "600" : "400", color: mode === id ? c.foreground : c.foregroundMuted,
        }}>{modes[id]}</Text>
      </Pressable>)}
      {order.ready && action("项目和会话排序","ArrowUpDown",()=>setSorting(true))}
      {action("共享额度","Gauge",()=>setQuota(true))}
      {action("归档、隐藏与回收站","Archive",()=>setTarget("archives"))}
      </>}
    </View>
    {!sorting && <SyncSummary {...{theme,layout,hosts,byHost,errors,manual}} refresh={syncAll}/>}
    {!!order.error && <Pressable onPress={()=>void order.reload()}><Text style={{fontSize:size,color:c.statusDanger,padding:8}}>{order.error}</Text></Pressable>}
    {!!failure && <Pressable onPress={()=>setFailure("")}><Text style={{fontSize:size,color:c.statusDanger,padding:8}}>{failure}</Text></Pressable>}
    {order.loading || settings.status==="loading" ? null : sorting && order.positions && rows.length ? <SortList rows={rows} positions={order.positions}
      theme={theme} height={height+2} scroll={scroll} drop={order.drop} render={item=>render({item})}/> : <FlatList
      initialNumToRender={restore.current ? Math.ceil((scroll.current+viewport.current)/height)+1 : undefined}
      onLayout={e=>{viewport.current=e.nativeEvent.layout.height;}}
      ref={list} onScroll={e=>{if(!restore.current)scroll.current=e.nativeEvent.contentOffset.y;}}
      onContentSizeChange={()=>{
        if(!restore.current)return;
        restore.current=false;
        list.current?.scrollToOffset({offset:scroll.current,animated:false});
      }}
      key={mode} data={rows} keyExtractor={item => item.node.key} renderItem={render}
      style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 6, paddingBottom: 16 }}
      ListEmptyComponent={<Text style={{ textAlign: "center", marginTop: 24, color: c.foregroundMuted, fontSize: size }}>
        暂无会话
      </Text>}
    />}
  </View>;
}
