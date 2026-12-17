import {useEffect,useRef,useState} from "react";
import {Pressable,Text,View} from "react-native";
import {useRpc,type PluginSidebarViewProps} from "@getpaseo/plugin/client";
import {Icon,ScrollView} from "@getpaseo/plugin/client/ui";
import {quotaView,type Reading,type Service} from "../shared/quota";

const names:Record<string,string>={"gemini-weekly":"Gemini · 每周","gemini-5h":"Gemini · 5 小时",
  "3p-weekly":"Claude / GPT · 每周","3p-5h":"Claude / GPT · 5 小时",weekly:"每周",five_hour:"5 小时"};
function stamp(t:number){
  const d=new Date(t);
  return (d.getMonth()+1)+"/"+d.getDate()+" "+d.toTimeString().slice(0,5);
}
export function QuotaPanel({theme,close}:{theme:PluginSidebarViewProps["theme"];close:()=>void}){
  const invoke=useRpc(quotaView);
  const [data,setData]=useState<Awaited<ReturnType<typeof invoke>>>();
  const [busy,setBusy]=useState("");
  const [error,setError]=useState("");
  const pending=useRef(false);
  const c=theme.colors, size=theme.fontSize?.sm??12;
  async function update(action:Service|"read"|"open"){
    if(pending.current)return;
    pending.current=true;
    if(action!=="read")setBusy(action);
    try{setData(await invoke({action}));setError("")}
    catch{setError("暂时无法读取，请稍后再试")}
    finally{pending.current=false;setBusy("")}
  }
  useEffect(()=>{
    void update("open");
    const timer=setInterval(()=>void update("read"),15000);
    return ()=>clearInterval(timer);
  },[]);
  function card(id:Service,label:string){
    const rows=(data?.rows??[]).filter((r:Reading)=>(r.source==="Codex")===(id==="codex"))
      .sort((a:Reading,b:Reading)=>Object.keys(names).indexOf(a.id)-Object.keys(names).indexOf(b.id));
    return <View key={id} style={{backgroundColor:c.surface1,borderRadius:10,padding:12,gap:12}}>
      <View style={{flexDirection:"row",alignItems:"center",justifyContent:"space-between"}}>
        <Text style={{color:c.foreground,fontSize:size+2,fontWeight:"600"}}>{label}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={label+"查官方"} disabled={!!busy} onPress={()=>void update(id)}
          style={{paddingHorizontal:10,minHeight:36,justifyContent:"center",borderRadius:7,backgroundColor:c.surface2}}>
          <Text style={{color:c.foreground,fontSize:size}}>{busy===id?"查询中…":"查官方"}</Text>
        </Pressable>
      </View>
      {!rows.length&&<Text style={{fontSize:size,color:c.foregroundMuted}}>{busy?"读取中…":"没有有效快照"}</Text>}
      {rows.map((r:Reading)=>{
        const old=Date.now()-r.at>=1800000;
        return <View key={r.id} style={{gap:5}}>
          <View style={{flexDirection:"row",justifyContent:"space-between",alignItems:"center"}}>
            <Text style={{fontSize:size,color:c.foreground}}>{names[r.id]}</Text>
            <Text style={{fontSize:size,color:c.foreground,fontWeight:"600"}}>剩余 {r.pct.toFixed(2)}%</Text>
          </View>
          <View style={{height:5,borderRadius:3,backgroundColor:c.surface2,overflow:"hidden"}}>
            <View style={{height:5,width:(r.pct+"%") as `${number}%`,backgroundColor:r.pct<=15?c.statusDanger:c.statusSuccess}}/>
          </View>
          <Text style={{fontSize:size-1,color:old?c.statusWarning:c.foregroundMuted}}>{r.host} · {r.source} {stamp(r.at)}{old?" · 已过时":""}</Text>
          {r.reset!=null&&<Text style={{color:c.foregroundMuted,fontSize:size-1}}>{stamp(r.reset)} 重置</Text>}
        </View>;
      })}
    </View>
  }
  return <View style={{flex:1,backgroundColor:c.surface0}}>
    <Pressable accessibilityRole="button" accessibilityLabel="返回会话列表" onPress={close} style={{padding:12,flexDirection:"row",alignItems:"center",gap:7}}>
      <Icon name="ChevronLeft" size={17} color={c.foreground}/>
      <Text style={{color:c.foreground,fontWeight:"600",fontSize:size+2}}>共享额度</Text>
    </Pressable>
    <ScrollView contentContainerStyle={{gap:10,padding:10}}>
      {(!!error||!!data?.notice||data?.peer===false)&&<Text style={{color:c.statusWarning,fontSize:size}}>{error||data?.notice||"另一台主机未连接，显示可用快照"}</Text>}
      {card("agy","反重力")}{card("codex","Codex")}
    </ScrollView>
  </View>;
}