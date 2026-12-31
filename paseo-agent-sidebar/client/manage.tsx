import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { RpcOutput } from "@getpaseo/plugin";
import { useHosts, useRpc, type PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { assign, archives, manage, type Target } from "../shared/manage";
import { providerNames, type Scope } from "./grouping";
import { ReleaseControl } from "./release";

type Preview = RpcOutput<typeof manage>;
type Entry = RpcOutput<typeof archives>["rows"][number];
type Props = Pick<PluginSidebarViewProps, "theme" | "layout"> & {
  target: Target | "archives"; onClose(): void;
  markers: readonly Scope[];
  shortcuts: { hostId: string; id: string; name: string }[];
  toggleShortcut(hostId:string, id:string, archive:boolean):Promise<void>;
};
const actions={hide:"隐藏",archive:"归档",native:"同步归档到 Codex",delete:"移入回收站",restore:"恢复",purge:"确认到期处理"};
type Action=keyof typeof actions;
const tabs={archive:"已归档",hidden:"已隐藏",trash:"回收站"};
const label=(provider:string)=>providerNames[provider]||provider;

export function ManagePanel({target, layout, theme, onClose, markers, shortcuts, toggleShortcut}:Props) {
  const hosts=useHosts().filter(h=>h.status==="online");
  const [host,setHost]=useState(target==="archives" ? hosts[0]?.serverId : target.hostId);
  const [tab,setTab]=useState<keyof typeof tabs>("archive");
  const [item,setItem]=useState<Target|null>(target==="archives" ? null : target);
  const [rows,setRows]=useState<Entry[]>();
  const [info,setInfo]=useState<Preview>();
  const [action,setAction]=useState<Action>();
  const [error,setError]=useState("");
  const [saving,setSaving]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const [consent,setConsent]=useState(false);
  const [choosing,setChoosing]=useState(false);
  const [destination,setDestination]=useState<string>();
  const move=useRpc(assign);
  const run=useRpc(manage);
  const list=useRpc(archives);
  const current=hosts.find(h=>h.serverId===host);
  const membership=item ? "" : JSON.stringify(markers.filter(m=>m.hostId===host));
  const c=theme.colors;
  const fontSize=theme.fontSize?.sm ?? 12;
  const minHeight=layout.compact ? 44 : 34;
  const normal={fontSize,color:c.foreground};
  const muted={fontSize,color:c.foregroundMuted};
  function select(next:Target|null){
    setInfo(undefined);setAction(undefined);setError("");setRows(undefined);
    setChoosing(false);setDestination(undefined);
    setItem(next);
  }
  useEffect(()=>{
    let active=true;
    setError("");setInfo(undefined);setRows(undefined);setAction(undefined);
    async function read(){
      if(!current) throw Error("主机离线");
      if(item){
        const {id,kind,hostId,provider}=item;
        const v=await run({hostId,id,kind,provider,action:"preview"});
        if(active) setInfo(v);
      }else{
        const v=await list({hostId:host,includeAgy:true});
        if(active) setRows(v.rows);
      }
    }
    read().catch(e=>{if(active)setError(e instanceof Error?e.message:"读取失败");});
    return ()=>{active=false;};
  },[item,host,current?.serverId,refresh,membership]);

  const project=item?.kind==="project";
  const object=project ? "项目" : item?.kind==="workspace" ? "工作区" : "会话";
  const oldShortcut=project && !item.provider && shortcuts.some(s=>s.id===item.id && s.hostId===host);
  const entry=info?.entry;
  const trash=entry?.bucket==="trash";
  const scope=target!=="archives" && target.kind==="project" ? target.provider : undefined;
  const nativeRestore=action==="restore" && info?.archived && !entry;
  const linkedRemoval=project && !!info?.linked && (action==="delete" || action==="purge");
  const disabledRemoval=!!(info?.busy || (project && (info?.terminals || info?.worktree)));
  function back(){
    if(destination)setDestination(undefined);
    else if(choosing)setChoosing(false);
    else if(action)setAction(undefined);
    else if(target==="archives" && item)select(null);
    else onClose();
  }
  async function categorize(projectId:string|null){
    if(!item || !info || saving)return;
    setSaving(true);setError("");
    try {
      await move({hostId:item.hostId,id:item.id,projectId,revision:info.revision});
      onClose();
    }catch(e){
      setError(e instanceof Error?e.message:"归类失败，请重新读取。");
      setChoosing(false);setDestination(undefined);setInfo(undefined);
    }finally{setSaving(false);}
  }
  async function confirm(){
    if(!item || !info || !action || saving)return;
    setSaving(true);setError("");
    try {
      if(oldShortcut && action==="restore" && !entry) await toggleShortcut(host,item.id,false);
      else {
        const {id,kind,hostId,provider}=item;
        await run({hostId,id,kind,provider,action,revision:info.revision,
          confirmNative:action==="native" || !!nativeRestore || (linkedRemoval && consent)});
      }
      if(target==="archives")select(null);
      else onClose();
    }catch(e){
      setError(e instanceof Error?e.message:"操作失败，请刷新后核对。");
      setAction(undefined);setInfo(undefined);
    }finally{setSaving(false);}
  }

  function button(label:string, icon:string, fn:()=>void, danger=false, selected=false) {
    const color=danger ? c.statusDanger : selected ? c.accent : c.foreground;
    return <Pressable accessibilityRole="button" disabled={saving} onPress={fn}
      style={({pressed})=>({minHeight,flexDirection:"row",alignItems:"center",gap:8,paddingHorizontal:8,
        backgroundColor:selected || pressed ? c.surface2 : c.surface1,borderRadius:7})}>
      <Icon name={icon} size={15} color={color}/>
      <Text numberOfLines={3} style={{flex:1,fontSize,color}}>{label}</Text>
    </Pressable>;
  }

  function option(id:Action,icon:string,title:string=actions[id]){
    return button(title,icon,()=>{setConsent(false);setAction(id);},id==="delete"||id==="purge");
  }
  const projectName=info?.choices?.find(p=>p.id===info.assigned)?.name;
  const selected=info?.choices?.find(p=>p.id===destination);
  if(choosing && info) return <ScrollView style={{flex:1,backgroundColor:c.surface0}} contentContainerStyle={{padding:10,gap:8}}>
    {button("归入项目","ArrowLeft",back)}
    {selected ? <>
      <Text style={normal}>{selected.name}</Text>
      <Text selectable style={muted}>{selected.path}</Text>
      <Text style={normal}>只调整侧栏归属，会话继续使用原目录，文件不移动。</Text>
      {button("确认归入","Check",()=>categorize(selected.id),false,true)}
    </> : info.choices?.length ? info.choices.map(p=><View key={p.id}>
      {button(p.name,"Folder",()=>setDestination(p.id),false,p.id===info.assigned)}
    </View>) : <Text style={muted}>此主机暂无可选项目</Text>}
  </ScrollView>;
  const visible:Entry[]=(rows??[]).filter(r=>(r.bucket==="native"?"archive":r.bucket)===tab);
  if(tab==="archive")for(const s of shortcuts){
    if(s.hostId===host && !visible.some(r=>r.kind==="project" && r.id===s.id))visible.push({...s,kind:"project",bucket:"archive",at:""});
  }
  const verb=action ? actions[action]+(["hide","archive","restore"].includes(action)?object:"") : "";
  const description =
    action==="delete" ? project
      ? "保留 30 天。到期移除全部 Agent 的项目登记，归档关联工作区，保留磁盘文件。范围有变化时暂停处理。"
      : "保留 30 天。到期仅删除 Paseo 会话记录，保留原客户端历史。新增消息会暂停删除。"
    : action==="purge" ? project ? "按当前范围移除项目登记并归档关联工作区，保留文件。" : "永久删除当前 Paseo 会话记录，保留原客户端历史。"
    : action==="restore" ? nativeRestore ? "恢复内置归档。关联的 Codex 原生会话也可能恢复。" : "取消本次收纳，原客户端不变。"
    : action==="hide" ? "仅从会话导航隐藏，可在「已隐藏」中找回。"
    : action==="native" ? "请求 Codex 归档原生会话，可能涉及关联子会话。原生端是否成功以 Codex 为准。"
    : "移至会话导航的「已归档」，不改原客户端或终端。";

  return <ScrollView style={{flex:1,backgroundColor:c.surface0}} contentContainerStyle={{padding:10,gap:8}}>
    {button(action ? verb : item ? "管理"+object : "会话管理","ArrowLeft",back)}
    {!item && <>
      {hosts.length>1 && hosts.map(h=><View key={h.serverId}>{button(h.label,"Monitor",()=>{if(host!==h.serverId){setRows(undefined);setHost(h.serverId);}},false,host===h.serverId)}</View>)}
      <View style={{flexDirection:"row",borderRadius:7,backgroundColor:c.surface1}}>
        {(Object.keys(tabs) as (keyof typeof tabs)[]).map(id=><Pressable key={id} accessibilityRole="tab"
          accessibilityState={{selected:id===tab}} onPress={()=>setTab(id)}
          style={{flex:1,minHeight,alignItems:"center",justifyContent:"center",borderRadius:7,backgroundColor:id===tab?c.surface2:undefined}}>
          <Text style={tab===id?normal:muted}>{tabs[id]}</Text>
        </Pressable>)}
      </View>
      {visible.some(r=>r.source) && <Text style={muted}>原生归档的会话请在对应客户端恢复。</Text>}
      {visible.map(r=><View key={JSON.stringify([r.kind,r.id,r.provider])}>
        {r.source ? <View style={{minHeight,flexDirection:"row",alignItems:"center",gap:8,paddingHorizontal:8}}>
          <Text style={muted}>{label(r.source)}</Text>
          <Text numberOfLines={3} style={{...normal,flex:1}}>{r.name}</Text>
        </View> : button((r.provider?label(r.provider)+" · ":"")+r.name,r.kind==="agent"?"MessageSquare":"Folder",
          ()=>select({kind:r.kind,id:r.id,hostId:r.hostId,provider:r.provider}))}
        {!!r.due && <Text style={muted}>{r.held?"已暂停，待复核":"到期 "+new Date(r.due).toLocaleDateString()}</Text>}
      </View>)}
      {rows && !visible.length && <Text style={muted}>暂无记录</Text>}
    </>}
    {item && info && <>
      <Text style={{fontSize:fontSize+1,fontWeight:"600",color:c.foreground}}>{info.name}</Text>
      <Text style={muted}>{current?.label}</Text>
      {!!info.path && <Text selectable style={muted}>{info.path}</Text>}
      {project && scope && !action && !entry &&
        <View style={{flexDirection:"row",gap:4}}>
          {[scope,undefined].map(id=><Pressable key={id || "*"} accessibilityRole="tab" accessibilityState={{selected:item.provider===id}}
            onPress={()=>select({...item,provider:id})}
            style={{flex:1,minHeight,alignItems:"center",justifyContent:"center",borderRadius:7,backgroundColor:item.provider===id?c.surface2:c.surface1}}>
            <Text style={item.provider===id?normal:muted}>{id?label(id):"全部 Agent"}</Text>
          </Pressable>)}
        </View>}
      {project && <Text style={normal}>{item.provider?label(item.provider):"全部 Agent"} · {info.sessions} 条会话{!item.provider?" · "+info.workspaces+" 个工作区":""}</Text>}
      {!item.provider && !!info.providers.length && <Text style={muted}>{info.providers.map(label).join(" · ")}</Text>}
      {!!entry?.due && <Text style={muted}>{entry.held?"已暂停，待复核":"到期 "+new Date(entry.due).toLocaleString()}</Text>}
      {action ? <>
        <Text style={{fontSize,color:action==="delete" || action==="purge"?c.statusDanger:c.foreground}}>{description}</Text>
        {linkedRemoval && <>
          {button("允许移除时同步归档 "+info.linked+" 条原生会话",consent?"CheckSquare":"Square",()=>setConsent(!consent),false,consent)}
          {!consent && <Text style={muted}>未授权联动，到期将保留在回收站待复核。</Text>}
        </>}
        {button("取消","X",()=>setAction(undefined))}
        {!(linkedRemoval && action==="purge" && !consent) && button(saving?"处理中…":"确认"+verb,
          action==="delete"||action==="purge"?"Trash2":"Check",confirm,action==="delete"||action==="purge",true)}
      </> : <>
        {(entry || info.archived || oldShortcut) && option("restore","ArchiveRestore",entry?.bucket==="hidden"?"取消隐藏":"恢复"+object)}
        {!info.archived && !entry && !oldShortcut && <>
          {item.kind==="agent" && info.providers.includes("codex") &&
            <ReleaseControl hostId={item.hostId} agentId={item.id} theme={theme} layout={layout}
              busy={info.busy} saving={saving} onSaving={setSaving} onRefresh={()=>setRefresh(refresh+1)}/>}
          {info.casual && <>
            {!!info.assigned && <Text style={muted}>{projectName?"侧栏归属 · "+projectName:"原归类项目不可用"}，仍使用上方目录</Text>}
            {button(info.assigned?"改归其他项目":"归入项目","Folder",()=>setChoosing(true))}
            {!!info.assigned && button("移回随便聊","MessageSquare",()=>categorize(null))}
          </>}
          {option("hide","EyeOff","隐藏"+object)}
          {option("archive","Archive","归档"+object)}
        </>}
        {!trash && info.canSync && !info.archived && !info.busy && option("native","RefreshCw")}
        {disabledRemoval ? <>
          <Text style={{fontSize,color:c.statusWarning}}>{info.busy?"有运行中、待审批或排队的任务。":info.worktree?"独立工作树不自动移除。":"请先关闭项目终端。"}</Text>
          {button("刷新","RefreshCw",()=>setRefresh(refresh+1))}
        </> : !item.provider && item.kind!=="workspace" && !oldShortcut &&
          (!trash ? option("delete","Trash2","删除"+object)
            : entry.due && Date.parse(entry.due)<=Date.now() ? option("purge","Trash2","复核到期处理") : null)}
      </>}
    </>}
    {!!error && <>
      <Text style={{color:c.statusDanger,fontSize}}>{error}</Text>
      {button("重新读取","RefreshCw",()=>setRefresh(refresh+1))}
    </>}
    {!error && !info && !rows && <Text style={muted}>正在读取…</Text>}
  </ScrollView>;
}
