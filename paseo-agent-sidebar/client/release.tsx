import { useEffect, useState } from "react";
import { Pressable, Text } from "react-native";
import { useRpc, type PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { release, type ReleaseResult } from "../shared/release";

type Props = Pick<PluginSidebarViewProps, "theme" | "layout"> & {
  hostId:string; agentId:string; busy:boolean; saving:boolean;
  onSaving(value:boolean):void; onRefresh():void;
};
const source={paseo:"PaseoX 占用",codex:"原生 Codex 占用",none:"未占用",unknown:"占用来源未知"};

export function ReleaseControl({hostId,agentId,theme,layout,busy,saving,onSaving,onRefresh}:Props){
  const request=useRpc(release);
  const [result,setResult]=useState<ReleaseResult>();
  useEffect(()=>{
    let active=true;
    request({hostId,agentId,action:"check"}).then(
      next=>{if(active)setResult(next);},
      ()=>{if(active)setResult({status:"unavailable",owner:"unknown",reason:"读取失败，请刷新"});}
    );
    return ()=>{active=false;};
  },[hostId,agentId]);

  const ready=result?.status==="ready" && result.owner==="paseo" && !busy;
  const released=result?.status==="released";
  async function unlock(){
    if(!ready || saving)return;
    onSaving(true);
    try {
      setResult(await request({hostId,agentId,action:"release"}));
    }catch{
      setResult({status:"unavailable",owner:"unknown",reason:"释放结果未确认，请刷新"});
    }finally{onSaving(false);}
  }

  const c=theme.colors;
  const protectedTask=busy || result?.status==="busy";
  const title=!result ? "正在检查占用…" : released ? "已释放占用"
    : ready ? (saving ? "正在释放…" : "释放占用") + " · " + source[result.owner]
    : [source[result.owner],protectedTask ? "任务受保护" : "",result.reason].filter(Boolean).join(" · ");
  const color=ready || released ? c.accent : protectedTask ? c.statusWarning : c.foregroundMuted;
  const disabled=!result || saving || busy;
  return <Pressable accessibilityRole="button" accessibilityState={{disabled}} disabled={disabled}
    accessibilityLabel={ready || disabled ? title : title+"，刷新占用状态"}
    onPress={ready ? unlock : onRefresh}
    style={({pressed})=>({minHeight:layout.compact?44:34,flexDirection:"row",alignItems:"center",gap:8,
      paddingHorizontal:8,backgroundColor:pressed?c.surface2:c.surface1,borderRadius:7})}>
    <Icon name={ready?"LockOpen":released?"Check":disabled?"Lock":"RefreshCw"} size={15} color={color}/>
    <Text accessibilityLiveRegion="polite" style={{flex:1,fontSize:theme.fontSize?.sm??12,color}}>{title}</Text>
  </Pressable>;
}
