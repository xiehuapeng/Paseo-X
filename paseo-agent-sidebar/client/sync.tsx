import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { syncMessage, warning, type Health } from "../shared/sync";

const manualMessage={pending:"同步中",failed:"手动同步失败",unavailable:"手动同步不可用",timeout:"手动同步超时"};
export type ManualSync=keyof typeof manualMessage|"done";

type Props=Pick<PluginSidebarViewProps,"theme"|"layout"> & {
  hosts:readonly {serverId:string;label:string;status:string}[];
  byHost:Record<string,{sync?:Health}>;
  errors:Record<string,boolean>;
  manual:Record<string,ManualSync>;
  refresh:()=>void;
};

function stamp(seconds:number|null) {
  if(!seconds) return "暂无成功记录";
  const d=new Date(seconds*1000), pad=(n:number)=>String(n).padStart(2,"0");
  const date=d.toDateString()===new Date().toDateString() ? "" : (d.getMonth()+1)+"/"+d.getDate()+" ";
  return date+pad(d.getHours())+":"+pad(d.getMinutes());
}

export function SyncSummary({hosts,byHost,errors,manual,theme,layout,refresh}:Props) {
  const [open,setOpen]=useState(false);
  const rows=hosts.flatMap(({serverId:id,label,status})=>{
    const sync=byHost[id]?.sync;
    const state=manual[id];
    const p=sync?.pending;
    const detail=p ? [p.writerBusy&&("原生写入占用 "+p.writerBusy),p.busy&&("忙碌 "+p.busy),
      p.retry&&("待重试 "+p.retry),p.review&&("待核对 "+p.review),p.partial&&("原文不全 "+p.partial),
      p.unreadable&&("导出失败 "+p.unreadable),p.empty&&("无文本 "+p.empty)].filter(Boolean).join(" · ") : "";
    if(status==="online" && state && state!=="done") {
      return [{id,label,detail,bad:state!=="pending",time:sync?stamp(sync.lastSuccess):"—",
        message:manualMessage[state]}];
    }
    if(status!=="online" || errors[id]) {
      const offline=status==="offline"||status==="error";
      return [{id,label,detail:"",bad:offline||!!errors[id],time:sync?stamp(sync.lastSuccess):"—",
        message:offline?"主机离线":errors[id]?"主机状态未刷新":"等待连接"}];
    }
    if(!sync) return [];
    return [{id,label,detail,bad:warning(sync.status),time:stamp(sync.lastSuccess),message:syncMessage[sync.status]}];
  });
  if(!rows.length) return null;
  const running=rows.find(r=>manual[r.id]==="pending" && !r.bad);
  const first=running??rows.find(r=>r.bad)??rows[0];
  const expandable=rows.length>1 || !!first.detail;
  const c=theme.colors,size=theme.fontSize?.sm??12;
  const line=(row:typeof first,showHost:boolean)=>{
    const color=row.bad?c.statusWarning:c.foregroundMuted;
    return <View key={row.id} style={{flexGrow:1,flexShrink:1,minHeight:28,flexDirection:"row",alignItems:"center",gap:6}}>
      <Text numberOfLines={1} style={{flex:1,color,fontSize:size}}>
        {row.message}{showHost?" · "+row.label:""}
      </Text>
      <Text accessibilityLabel={"上次同步成功 "+row.time} style={{color,fontSize:size}}>{row.time}</Text>
    </View>;
  };
  return <View style={{paddingHorizontal:12}}>
    <Pressable accessibilityRole="button" disabled={!!running}
      accessibilityState={{expanded:expandable?open:undefined,busy:!!running,disabled:!!running}}
      accessibilityLabel={first.message+" "+first.label+" "+first.time+(running?"":"，立即同步")}
      onPress={()=>{if(!running){refresh();setOpen(!expandable || !open);}}}
      style={{minHeight:layout.compact?40:28,flexDirection:"row",alignItems:"center",gap:6}}>
      <Icon name={running?"Clock":first.bad?"TriangleAlert":"RefreshCw"} size={14}
        color={first.bad?c.statusWarning:c.foregroundMuted}/>
      {line(first,hosts.length>1)}
      {expandable && <Icon name={open?"ChevronUp":"ChevronDown"} color={c.foregroundMuted} size={14}/>}
    </Pressable>
    {open && expandable && <ScrollView style={{maxHeight:120}}>
      {[first,...rows.filter(r=>r!==first)].filter(row=>row!==first||row.detail).map(row=><View key={row.id}>
        {row!==first && line(row,true)}
        {!!row.detail && <Text style={{color:c.foregroundMuted,fontSize:size,paddingBottom:6}}>{row.detail}</Text>}
      </View>)}
    </ScrollView>}
  </View>;
}
