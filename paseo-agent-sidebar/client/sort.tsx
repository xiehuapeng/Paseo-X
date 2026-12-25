import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, View, type ScrollView as NativeScroll, type GestureResponderEvent } from "react-native";
import { defineSettings } from "@getpaseo/plugin";
import { useSettings, type PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import { move, orderTree, type Position } from "./ordering";
import type { Mode, TreeNode } from "./grouping";

const orderSettings=defineSettings({
  id:"session-order",version:1,scope:"device",
  schema:z.object({
    automatic:z.array(z.string()).default(["recent"]),
    groups:z.record(z.string(),z.array(z.string())).default({}),
  }),
});

export function useOrder(tree:TreeNode[],mode:Mode,layoutReady:boolean) {
  const settings=useSettings(orderSettings);
  const ready=settings.status==="ready" && layoutReady;
  const fixed=ready && !settings.values.automatic.includes(mode);
  const ordered=fixed ? orderTree(tree,mode,settings.values.groups) : undefined;
  const busy=useRef(false);
  async function save(next:z.output<typeof orderSettings.schema>) {
    if(!ready || busy.current || settings.saving)return;
    busy.current=true;
    await settings.save(next,settings.revision);
    busy.current=false;
  }
  // Snapshot every branch, including folded ones, only when previously unseen IDs appear.
  useEffect(()=>{
    if(ready && ordered && ordered.groups!==settings.values.groups && !settings.saveError)
      void save({...settings.values,groups:ordered.groups});
  });
  function setFixed(enable:boolean) {
    if(!ready || fixed===enable)return;
    const {automatic,groups}=settings.values;
    void save(enable ? {automatic:automatic.filter(id=>id!==mode),groups:orderTree(tree,mode,groups).groups}
      : {automatic:[...automatic,mode],groups});
  }
  function drop(from:Position,to:Position,after:boolean) {
    if(!ready || !ordered)return;
    const groups=move(ordered.groups,from,to,after);
    if(groups!==ordered.groups)void save({...settings.values,groups});
  }
  const error=settings.saveError ? "顺序未保存，点此重新加载" :
    settings.status==="error" || settings.status==="invalid" ? "无法读取顺序，点此重试" : "";
  return {tree:ordered?.tree??tree,positions:ordered?.positions,ready,fixed,setFixed,drop,
    error,reload:settings.reload,saving:settings.saving,loading:settings.status==="loading"};
}

type Row={node:TreeNode;depth:number};
type Props={
  rows:Row[];positions:Map<string,Position>;height:number;theme:PluginSidebarViewProps["theme"];
  scroll:{current:number};
  render:(row:Row)=>ReactNode;drop:(from:Position,to:Position,after:boolean)=>void;
};
type Drag={key:string;start:number;offset:number;pointer:number;y:number};
type Pointer={
  nativeEvent:{pointerId:number;pageY:number;button:number};
  currentTarget:{setPointerCapture(id:number):void;focus():void};preventDefault():void;
};

export function SortList({rows,positions,height,theme,scroll,render,drop}:Props) {
  const list=useRef<NativeScroll>(null);
  const offset=useRef(scroll.current),viewport=useRef(0),restore=useRef(true);
  const active=useRef<Drag|null>(null);
  const [drag,paint]=useState<Drag|null>(null);
  const groups=new Map<string,number[]>();
  rows.forEach(({node},i)=>{
    const p=positions.get(node.key);
    if(!p)return;
    if(!groups.has(p.scope))groups.set(p.scope,[]);
    groups.get(p.scope)!.push(i);
  });
  const source=drag ? rows.findIndex(r=>r.node.key===drag.key) : -1;
  function destination(d:Drag) {
    const from=positions.get(d.key);
    if(!from)return;
    const dy=d.y-d.start+offset.current-d.offset;
    const index=rows.findIndex(r=>r.node.key===d.key);
    let at=index+Math.round(dy/height);
    if(index<0 || at<0 || at>=rows.length)return;
    // An expanded project and its visible descendants form one drop target.
    while(at>0 && rows[at].depth>rows[index].depth)at--;
    const to=positions.get(rows[at].node.key);
    if(!to || from.scope!==to.scope || index===at)return;
    const after=at>index;
    let edge=at;
    if(after)while(edge+1<rows.length && rows[edge+1].depth>rows[at].depth)edge++;
    return {from,to,after,edge};
  }
  function start(key:string,y:number,pointer=0) {
    if(active.current)return;
    active.current={key,start:y,y,pointer,offset:offset.current};
    paint(active.current);
  }
  function update(y:number,pointer=0) {
    if(active.current?.pointer!==pointer)return;
    active.current={...active.current,y};
    paint(active.current);
  }
  function finish(y?:number,pointer=0) {
    const d=active.current;
    if(!d || d.pointer!==pointer)return;
    active.current=null;
    paint(null);
    const target=y===undefined ? undefined : destination({...d,y});
    if(target)drop(target.from,target.to,target.after);
  }
  useEffect(()=>{
    if(source<0)return;
    const timer=setInterval(()=>{
      const d=active.current;
      if(!d || d.y===d.start)return;
      const y=(source+0.5)*height-d.offset+d.y-d.start;
      const step=y<28 ? -12 : y>viewport.current-28 ? 12 : 0;
      if(!step)return;
      const next=Math.max(0,Math.min(rows.length*height-viewport.current,offset.current+step));
      if(next===offset.current)return;
      offset.current=next;
      list.current?.scrollTo({y:next,animated:false});
      paint({...d});
    },32);
    return ()=>clearInterval(timer);
  },[source,height,rows.length]);
  const target=drag && destination(drag);
  const c=theme.colors;
  return <ScrollView ref={list} style={{flex:1}} contentContainerStyle={{paddingHorizontal:6}}
    onLayout={e=>{viewport.current=e.nativeEvent.layout.height;}}
    onContentSizeChange={()=>{
      if(!restore.current)return;
      restore.current=false;
      list.current?.scrollTo({y:offset.current,animated:false});
    }}
    onScroll={e=>{scroll.current=offset.current=e.nativeEvent.contentOffset.y;}} scrollEventThrottle={16}
    scrollEnabled={!drag}>
    {rows.map((row,index)=>{
      const {node}=row;
      const pos=positions.get(node.key);
      const peers=pos && groups.get(pos.scope);
      function step(direction:number) {
        if(!pos || !peers)return;
        const i=peers[peers.indexOf(index)+direction];
        if(i!==undefined)drop(pos,positions.get(rows[i].node.key)!,direction>0);
      }
      const lifted=drag && index===source;
      const events=Platform.OS==="web" ? {
        onPointerDown:(e:Pointer)=>{
          if(e.nativeEvent.button!==0)return;
          e.preventDefault();
          e.currentTarget.focus();
          e.currentTarget.setPointerCapture(e.nativeEvent.pointerId);
          start(node.key,e.nativeEvent.pageY,e.nativeEvent.pointerId);
        },
        onPointerMove:(e:Pointer)=>update(e.nativeEvent.pageY,e.nativeEvent.pointerId),
        onPointerUp:(e:Pointer)=>finish(e.nativeEvent.pageY,e.nativeEvent.pointerId),
        onPointerCancel:(e:Pointer)=>finish(undefined,e.nativeEvent.pointerId),
        onLostPointerCapture:(e:Pointer)=>finish(undefined,e.nativeEvent.pointerId),
        onKeyDown:(e:{key:string;preventDefault():void})=>{
          if(e.key==="ArrowUp" || e.key==="ArrowDown"){e.preventDefault();step(e.key==="ArrowUp"?-1:1);}
          if(e.key==="Escape" && active.current)finish(undefined,active.current.pointer);
        },
      } : {
        onStartShouldSetResponder:()=>true,onResponderTerminationRequest:()=>false,
        onResponderGrant:(e:GestureResponderEvent)=>start(node.key,e.nativeEvent.pageY),
        onResponderMove:(e:GestureResponderEvent)=>update(e.nativeEvent.pageY),
        onResponderRelease:(e:GestureResponderEvent)=>finish(e.nativeEvent.pageY),
        onResponderTerminate:()=>finish(),
      };
      return <View key={node.key} style={{height,flexDirection:"row",alignItems:"center",
        ...(lifted && {zIndex:2,backgroundColor:c.surface2,borderRadius:6,opacity:0.88,
          transform:[{translateY:drag.y-drag.start+offset.current-drag.offset}]})}}>
        <View style={{flex:1,minWidth:0}}>{render(row)}</View>
        {peers && peers.length>1 && <View {...events} accessible accessibilityRole="adjustable"
          accessibilityLabel={node.kind==="agent"?"拖动会话":"拖动项目"}
          accessibilityActions={[{name:"increment",label:"下移"},{name:"decrement",label:"上移"}]}
          onAccessibilityAction={e=>step(e.nativeEvent.actionName==="increment"?1:-1)}
          tabIndex={0} style={[{height,width:height,justifyContent:"center",alignItems:"center"},
            Platform.OS==="web" && ({touchAction:"none",cursor:lifted?"grabbing":"grab"} as object)]}>
          <Icon name="GripVertical" size={18} color={lifted?c.accent:c.foregroundMuted}/>
        </View>}
        {target?.edge===index && <View pointerEvents="none" style={{position:"absolute",
          left:8+row.depth*10,right:4,height:2,backgroundColor:c.accent,...(target.after?{bottom:0}:{top:0})}}/>}
      </View>;
    })}
  </ScrollView>;
}
