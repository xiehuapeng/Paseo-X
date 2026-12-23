import {useEffect,useRef,useState} from "react";
import {ActivityIndicator,Image,Modal,Pressable,SafeAreaView,ScrollView,Text,View} from "react-native";
import {useRpc,useWorkspaceLayout,useWorkspace} from "@getpaseo/plugin/client";
import {useToast} from "@getpaseo/plugin/client/ui";
import {chunk,format,type Entry} from "../shared/preview";
import {Action,Thumb,usePage,type Common} from "./controls";
import {save} from "./download";
import {Video} from "./video";

function Canvas({uri,width,height,zoom}:{uri:string;width:number;height:number;zoom:number}){
  const [area,setArea]=useState({width:0,height:0});
  const fit=Math.min(area.width/width,area.height/height)*zoom;
  const w=Math.ceil(width*fit),h=Math.ceil(height*fit);
  return <View style={{flex:1,minHeight:0,overflow:"hidden"}} onLayout={e=>setArea(e.nativeEvent.layout)}>
    {w>0&&h>0&&<ScrollView horizontal contentContainerStyle={{flexGrow:1,justifyContent:"center"}}>
      <ScrollView style={{width:Math.max(area.width,w)}} contentContainerStyle={{
        flexGrow:1,alignItems:"center",justifyContent:"center"}}>
        <Image source={{uri}} resizeMode="contain" style={{width:w,height:h}}/>
      </ScrollView>
    </ScrollView>}
  </View>;
}

export function Viewer({theme,workspaceId,entry,compact,back,previous,next,full,toggle}:Common & {
  entry:Entry;compact:boolean;back?:()=>void;previous?:()=>void;next?:()=>void;full:boolean;toggle:()=>void
}){
  const c=theme.colors, type=format(entry.path);
  const [page,setPage]=useState(1),[zoom,setZoom]=useState(1),[retry,setRetry]=useState(0);
  const [saving,setSaving]=useState<number>();
  const [strip,setStrip]=useState(!compact && type==="document");
  const [start,setStart]=useState(1);
  const [available,setAvailable]=useState(480);
  const count=Math.max(2,Math.min(8,Math.floor((available-86)/80)));
  const state=usePage(workspaceId,entry.path,type==="video"?"video":"page",page,
    type==="image"?2200:compact?1320:1680,entry.modified+retry);
  const resume=useRef({seconds:0,rate:1,playing:false});
  const bytes=useRpc(chunk);
  const toast=useToast();
  const layout=useWorkspaceLayout(workspaceId);
  const root=useWorkspace(workspaceId,w=>w.directory);
  const path=entry.path;
  const total=useRef(1);
  if(state?.pages)total.current=state.pages;
  const pages=total.current;
  const go=(n:number)=>{setPage(n);setZoom(1);};
  useEffect(()=>{setStart(1+Math.floor((page-1)/count)*count);},[page,count]);
  function reveal(){
    const base=root?.replace(/\\/g,"/").replace(/\/+$/,"")+"/";
    const absolute=path.replace(/\\/g,"/");
    if(!root||!absolute.toLowerCase().startsWith(base.toLowerCase()))return toast.error("文件不在当前工作区");
    try{
      layout.open({panelId:"paseo/files",params:{reveal:absolute.slice(base.length)}},{placement:{type:"explorer"}});
    }catch{toast.error("无法定位文件");}
  }
  async function download(){
    setSaving(0);
    try {
      const done=await save(entry.name,entry.size,(offset,length)=>bytes({workspaceId,path,offset,length,modified:entry.modified}),setSaving);
      if(!done){
        reveal();
        toast.show(compact?"长按定位到的文件，选择「下载」":"右键定位到的文件，选择「下载」");
      }
    } catch {toast.error("下载未完成，请重新打开文件后再试");}
    finally{setSaving(undefined);}
  }
  const toolbar={flexDirection:"row",alignItems:"center",paddingHorizontal:6,backgroundColor:c.surface0} as const;
  const body=<View style={{flex:1,minHeight:0,backgroundColor:c.surface1}} onLayout={e=>setAvailable(e.nativeEvent.layout.width)}>
    {!full&&<View style={toolbar}>
      {back&&<Action theme={theme} icon="ArrowLeft" label="返回会话文件" onPress={back}/>}
      <Text numberOfLines={1} ellipsizeMode="middle" style={{flex:1,color:c.foreground,fontWeight:"600",fontSize:14,paddingHorizontal:6}}>{entry.name}</Text>
      <Action theme={theme} icon="FolderOpen" label="定位所在文件夹" onPress={reveal}/>
      <Action theme={theme} icon="Download" label="下载原文件" disabled={saving!==undefined}
        text={saving!==undefined?saving+"%":undefined} onPress={download}/>
      <Action theme={theme} icon="Maximize" label="全屏查看" onPress={toggle}/>
    </View>}
    {full&&<View style={{...toolbar,justifyContent:"flex-end"}}>
      <Action theme={theme} icon="Minimize" label="退出全屏" onPress={toggle}/>
    </View>}
    {!state?<View style={{flex:1,justifyContent:"center",alignItems:"center",gap:12}}>
      <ActivityIndicator color={c.accent}/>
      <Text style={{fontSize:13,color:c.foregroundMuted}}>{type==="video"?"正在准备视频…":"正在读取预览…"}</Text>
    </View>:state.error?<View style={{flex:1,justifyContent:"center",alignItems:"center",padding:20,gap:12}}>
      <Text style={{color:c.foreground}}>{state.error}</Text>
      <Action theme={theme} icon="RefreshCw" text="重试" label="重新载入" onPress={()=>setRetry(r=>r+1)}/>
    </View>:type==="video"?
      <View style={{flex:1,minHeight:0,backgroundColor:"#090d13"}}>
        <Video name={entry.name} size={state.size!} mime={state.mime!} fullscreen={full}
          resume={resume} onFullscreen={toggle}
          read={(offset,length)=>bytes({workspaceId,path,offset,length,version:state.version!})}/>
      </View>:<Canvas uri={state.image!} width={state.width!} height={state.height!} zoom={zoom}/>}
    {type!=="video"&&<>
      {!full&&strip&&pages>1&&<View style={{...toolbar,justifyContent:"center",height:76}}>
        <Action theme={theme} icon="ChevronLeft" label="上一组" disabled={start===1} onPress={()=>setStart(Math.max(1,start-count))}/>
        {Array.from({length:Math.min(count,pages-start+1)},(_,i)=>start+i).map(n=>
          <Pressable key={n} accessibilityRole="button" accessibilityLabel={"第 "+n+" 页"} onPress={()=>go(n)}
            style={{height:62,width:76,alignItems:"center",gap:2}}>
            <View style={{width:70,height:46}}>
              <Thumb theme={theme} workspaceId={workspaceId} path={path} page={n} selected={page===n} revision={entry.modified}/>
            </View>
            <Text style={{fontSize:11,color:page===n?c.accent:c.foregroundMuted}}>{n}</Text>
          </Pressable>)}
        <Action theme={theme} icon="ChevronRight" label="下一组" disabled={start+count>pages} onPress={()=>setStart(start+count)}/>
      </View>}
      <View style={{...toolbar,justifyContent:"center",flexWrap:"wrap"}}>
        {!full&&pages>1&&<Action theme={theme} selected={strip} icon="LayoutGrid" label="缩略图" onPress={()=>setStrip(!strip)}/>}
        {(pages>1||previous||next)&&<>
          <Action theme={theme} icon="ChevronLeft" label={type==="image"?"上一张":"上一页"}
            disabled={page<=1&&!previous} onPress={()=>page>1?go(page-1):previous?.()}/>
          {pages>1&&<Text style={{color:c.foreground,fontSize:13}}>{page} / {pages}</Text>}
          <Action theme={theme} icon="ChevronRight" label={type==="image"?"下一张":"下一页"}
            disabled={page>=pages&&!next} onPress={()=>page<pages?go(page+1):next?.()}/>
        </>}
        <Action theme={theme} icon="ZoomOut" label="缩小" disabled={zoom<=0.5} onPress={()=>setZoom(zoom-0.25)}/>
        <Pressable accessibilityLabel="适应窗口" accessibilityRole="button" onPress={()=>setZoom(1)}
          style={{minHeight:42,minWidth:38,alignItems:"center",justifyContent:"center"}}>
          <Text style={{color:c.foreground,fontSize:12}}>{Math.round(zoom*100)}%</Text>
        </Pressable>
        <Action theme={theme} icon="ZoomIn" label="放大" disabled={zoom>=4} onPress={()=>setZoom(zoom+0.25)}/>
      </View>
    </>}
  </View>;
  return full?<Modal visible animationType="fade" presentationStyle="fullScreen"
    supportedOrientations={["portrait","landscape"]} onRequestClose={toggle}>
    <SafeAreaView style={{flex:1,backgroundColor:c.surface0}}>{body}</SafeAreaView>
  </Modal>:body;
}
