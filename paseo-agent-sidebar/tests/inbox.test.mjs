import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { inboxItem, inboxRead } from "../shared/inbox.ts";

const source = readFileSync(new URL("../client/inbox.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
});
const text = "两段正文\n\n![图片](./MuseFiles/a.png)\n\n[视频](./MuseFiles/b.mp4)\n\n1. 确认\n2. 返回";

// Drive the actual component with isolated view and focus events. No daemon connection.
function mount({ hostId="laptop", current="chat", newest="msg", focused=true, active=true, native=false, y=0 }={}) {
  const api = {}, calls = [];
  const events = { focused, y };
  const render = (type,props) => typeof type === "function" ? type(props) : props;
  const modules = {
    "react/jsx-runtime": { jsx:render, jsxs:render },
    "react": {
      useRef:()=>({current:{measureInWindow:cb=>cb(0,events.y,300,100)}}),
      useEffect:fn=>{ events.close=fn(); },
    },
    "react-native": {
      View:"View", Dimensions:{get:()=>({width:400,height:800})},
      AppState:{ currentState:active?"active":"background", addEventListener:()=>({remove(){}}) },
    },
    "@getpaseo/plugin/client": {
      useAgent:(id,select)=>select({id,hostId,workspaceId:"w",provider:"museai",metadata:{museUnread:newest}}),
      useWorkspaceLayout:(_,select)=>select({focusedTabId:"tab",tabs:[{id:"tab",panelId:"paseo/agent",params:{agentId:current}}]}),
      useRpc:contract=>async input=>{ assert.equal(contract,inboxRead); calls.push(inboxRead.input.parse(input)); },
    },
    "@getpaseo/plugin/client/ui":{ Markdown:props=>{assert.equal(props.children,text);} },
    "../shared/inbox":{inboxRead},
  };
  class Observer {
    constructor(cb){ events.move=visible=>cb([{isIntersecting:visible,intersectionRatio:Number(visible)}]); }
    observe(){} disconnect(){}
  }
  const window = {addEventListener:(key,cb)=>{events[key]=cb;},removeEventListener(){}};
  new Function("exports","require","window","document","IntersectionObserver","setInterval","clearInterval",outputText)(
    api, name=>modules[name], window, {hasFocus:()=>events.focused}, Observer,
    cb=>{ events.tick=cb; }, ()=>{ delete events.tick; });
  api.InboxCard({agentId:"chat",host:{id:"laptop"},layout:{platform:native?"ios":"web"},
    item:{ data:inboxItem.parse({id:"msg",text}) }});
  return {calls,events};
}

test("同名跨主机、其他标签页、旧卡片及后台窗口不清未读",()=>{
  for(const options of [{hostId:"other"},{current:"other"},{newest:"next"},{active:false}]) {
    const {calls,events}=mount(options);
    events.move?.(true);
    assert.deepEqual(calls,[]);
  }
});

test("当前窗口聚焦且最新卡片可见时才确认一次，切走后忽略迟到事件",()=>{
  const {calls,events}=mount({focused:false});
  events.move(true);
  events.move(false);
  events.focused=true;
  events.focus();
  assert.deepEqual(calls,[]);
  events.move(true);
  events.focus();
  assert.deepEqual(calls,[{agentId:"chat",id:"msg"}]);
  const inactive=mount();
  inactive.events.close();
  inactive.events.move(true);
  assert.deepEqual(inactive.calls,[]);
});

test("手机只在前台且当前聊天卡片与屏幕相交时清未读",()=>{
  for(const options of [{y:820},{y:-110},{active:false},{current:"other"}])
    assert.deepEqual(mount({native:true,...options}).calls,[]);
  assert.deepEqual(mount({native:true,y:700}).calls,[{agentId:"chat",id:"msg"}]);
});

test("手机预加载的消息滚到屏幕内才清未读",()=>{
  const {calls,events}=mount({native:true,y:900});
  events.tick();
  assert.deepEqual(calls,[]);
  events.y=600;
  events.tick();
  events.tick();
  assert.deepEqual(calls,[{agentId:"chat",id:"msg"}]);
  events.close();
  assert.equal(events.tick,undefined);
});
