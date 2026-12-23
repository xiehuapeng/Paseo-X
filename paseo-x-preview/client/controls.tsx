import { useEffect, useRef, useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { format,preview,type Rendered } from "../shared/preview";

export type Common={theme:PluginTheme;workspaceId:string};
export function Action({theme,icon,label,text,onPress,disabled,selected}:{
  theme:PluginTheme;icon:string;label:string;text?:string;onPress:()=>void;disabled?:boolean;selected?:boolean
}){
  const c=theme.colors;
  const color=selected?c.accent:c.foreground;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
    onPress={onPress} accessibilityState={{selected,disabled}}
    style={({pressed})=>({minHeight:42,minWidth:40,flexDirection:"row",alignItems:"center",
      justifyContent:"center",gap:6,paddingHorizontal:8,borderRadius:9,opacity:disabled?0.35:1,
      backgroundColor:pressed||selected?c.surface2:"transparent"})}>
    <Icon name={icon} size={18} color={color}/>
    {text && <Text style={{color,fontSize:13,fontWeight:"500"}}>{text}</Text>}
  </Pressable>;
}

export function usePage(workspaceId:string,path:string,kind:"page"|"thumb"|"video",page:number,width:number,revision:number) {
  const rpc=useRpc(preview);
  const call=useRef(rpc);
  call.current=rpc;
  const key=JSON.stringify([workspaceId,path,kind,page,width,revision]);
  const [state,setState]=useState<{key:string;value:Rendered}>();
  useEffect(()=>{
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    async function get(){
      try {
        const value=await call.current({workspaceId,path,kind,page,width});
        if(!active)return;
        if(value.pending)timer=setTimeout(()=>void get(),700);
        else setState({key,value});
      } catch {
        if(active)setState({key,value:{pages:0,error:"暂时无法连接文件所在的主机"}});
      }
    }
    void get();
    return ()=>{active=false;clearTimeout(timer);};
  },[key]);
  return state?.key===key ? state.value : undefined;
}

export function Thumb({theme,workspaceId,path,page=1,selected,revision=0}:Common & {
  path:string;page?:number;selected?:boolean;revision?:number;
}) {
  const value=usePage(workspaceId,path,"thumb",page,180,revision);
  const c=theme.colors;
  return <View style={{width:"100%",height:"100%",alignItems:"center",justifyContent:"center",
      borderRadius:6,borderWidth:selected?2:1,borderColor:selected?c.accent:c.border,
      overflow:"hidden",backgroundColor:c.surface1}}>
    {value?.image?<Image resizeMode={format(path)==="image"?"cover":"contain"}
      source={{uri:value.image}} style={{width:"100%",height:"100%"}}/>:
      <Icon name={format(path)==="image"?"Image":"FileText"} color={c.foregroundMuted} size={20}/>}
  </View>;
}
