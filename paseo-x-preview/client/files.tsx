import {useEffect,useRef,useState} from "react";
import {ActivityIndicator,FlatList,Pressable,Text,View} from "react-native";
import {useAgent,useRpc,useWorkspaceLayout,type PluginAgentPanelProps,
  type PluginChatFooterItemProps,type PluginFilePanelProps} from "@getpaseo/plugin/client";
import {Icon,useToast} from "@getpaseo/plugin/client/ui";
import {format,results,type Entry} from "../shared/preview";
import {Action,Thumb,type Common} from "./controls";
import {Viewer} from "./viewer";

function Link({theme,workspaceId,agentId}:Common & {agentId:string}){
  const layout=useWorkspaceLayout(workspaceId);
  const toast=useToast();
  return <View style={{alignSelf:"flex-start",marginHorizontal:12,marginVertical:4}}>
    <Action theme={theme} icon="FolderOpen" text="会话文件" label="打开会话文件"
      onPress={()=>{
        try{layout.open({panelId:"paseo-x-preview/outputs",params:{agentId}});}
        catch{toast.error("请在当前工作区的面板菜单打开会话文件");}
      }}/>
  </View>;
}

export function FilesLink({theme,agentId}:PluginChatFooterItemProps){
  const id=useAgent(agentId,a=>a.workspaceId);
  return id?<Link workspaceId={id} theme={theme} agentId={agentId}/>:null;
}

function describe(n:number){
  if(n<1024)return n+" B";
  if(n<1048576)return Math.ceil(n/1024)+" KB";
  return (n/1048576).toFixed(1)+" MB";
}

export function AgentFiles(props:PluginAgentPanelProps){
  return <Gallery key={props.params.agentId} {...props}/>;
}
function Gallery({theme,layout,params,workspaceId,revision}:PluginAgentPanelProps){
  const agentId=params.agentId;
  const lookup=useRpc(results);
  const rpc=useRef(lookup);
  rpc.current=lookup;
  const [files,setFiles]=useState<Entry[]>(),[error,setError]=useState(false);
  const [selected,select]=useState<Entry>();
  const [full,setFull]=useState(false);
  const [refresh,reload]=useState(0);
  const tabs=useWorkspaceLayout(workspaceId);
  const toast=useToast();
  const status=useAgent(agentId,a=>a.status);
  const c=theme.colors;
  useEffect(()=>{
    let live=true;
    setError(false);
    rpc.current({workspaceId,agentId}).then(value=>{
      if(live)setFiles(value.files);
    },()=>{if(live)setError(true);});
    return ()=>{live=false;};
  },[workspaceId,agentId,revision,refresh,status]);
  useEffect(()=>{select(undefined);setFull(false);},[revision]);
  if(selected){
    const pictures=files?.filter(f=>format(f.path)==="image")??[];
    const i=pictures.findIndex(f=>f.path===selected.path);
    return <Viewer key={selected.path} entry={selected} theme={theme} workspaceId={workspaceId}
      full={full} toggle={()=>setFull(v=>!v)}
      compact={layout.compact} back={()=>{select(undefined);reload(r=>r+1);}}
      previous={i>0?()=>select(pictures[i-1]):undefined}
      next={i>=0&&i+1<pictures.length?()=>select(pictures[i+1]):undefined}/>;
  }
  const open=(item:Entry)=>{
    if(format(item.path)!=="other")return select(item);
    try{tabs.open({panelId:"paseo/file",params:{path:item.path}});}
    catch{toast.error("无法打开文件");}
  };
  return <View style={{flex:1,minHeight:0,backgroundColor:c.surface0}}>
    <View style={{flexDirection:"row",alignItems:"center",paddingLeft:16,paddingRight:6}}>
      <Text style={{fontSize:13,fontWeight:"600",color:c.foregroundMuted,flex:1}}>
        {files?files.length+" 个文件":"会话文件"}
      </Text>
      <Action theme={theme} icon="RefreshCw" label="刷新会话文件" onPress={()=>reload(r=>r+1)}/>
    </View>
    {error||!files?.length?<View style={{flex:1,justifyContent:"center",alignItems:"center",padding:24}}>
      {error||files?<Text style={{color:c.foregroundMuted,textAlign:"center"}}>{error?
        "无法读取会话文件，请刷新重试":"暂未找到本会话中提到或写入的工作区文件"}</Text>:<ActivityIndicator color={c.accent}/>}
    </View>:<FlatList data={files} keyExtractor={file=>file.path} initialNumToRender={8} windowSize={3}
      renderItem={({item})=>{
        const type=format(item.path);
        const ext=item.name.split(".").pop()?.toUpperCase()??"";
        const icon=type==="video"?"Film":type==="other"?"File":/PPT|ODP/.test(ext)?"Presentation":
          /XLS|ODS/.test(ext)?"Table2":"FileText";
        return <Pressable accessibilityRole="button" accessibilityLabel={item.name} onPress={()=>open(item)}
          style={({pressed})=>({flexDirection:"row",alignItems:"center",paddingHorizontal:15,
            paddingVertical:11,gap:12,backgroundColor:pressed?c.surface2:c.surface0})}>
          <View style={{width:58,height:47,borderRadius:7,alignItems:"center",justifyContent:"center",backgroundColor:c.surface1}}>
            {type==="image"?<Thumb theme={theme} workspaceId={workspaceId} path={item.path} revision={item.modified}/>:
              <Icon name={icon} color={c.accent} size={22}/>}
          </View>
          <View style={{flex:1,gap:4}}>
            <Text numberOfLines={1} ellipsizeMode="middle" style={{color:c.foreground,fontWeight:"500",fontSize:14}}>{item.name}</Text>
            <Text style={{fontSize:12,color:c.foregroundMuted}}>{describe(item.size)+"   ·   "+new Date(item.modified).toLocaleDateString()}</Text>
          </View>
          <Icon name="ChevronRight" color={c.foregroundMuted} size={16}/>
        </Pressable>;
      }}/>}
  </View>;
}

export function FileView({theme,layout,workspaceId,file,revision}:PluginFilePanelProps){
  const [change,mark]=useState(0);
  const [full,setFull]=useState(false);
  useEffect(()=>file.watch(()=>mark(n=>n+1)),[file]);
  const entry={path:file.path,name:file.name,size:file.size,modified:Date.parse(file.modifiedAt)};
  return <Viewer key={JSON.stringify([file.path,revision,change])} entry={entry} workspaceId={workspaceId}
    theme={theme} compact={layout.compact} full={full} toggle={()=>setFull(v=>!v)}/>;
}
