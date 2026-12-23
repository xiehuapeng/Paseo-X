import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { release } from "../shared/release.ts";

function load(file,modules){
  const source=readFileSync(new URL("../client/"+file,import.meta.url),"utf8");
  const {outputText}=ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  const api={};
  new Function("exports","require",outputText)(api,key=>modules[key]);
  return api;
}

test("right click opens only the selected web session menu and leaves native long press intact",()=>{
  for(const OS of ["web","ios","android"]){
    const {contextMenu}=load("web.ts",{"react-native":{Platform:{OS}}});
    const events=[];
    assert.deepEqual(contextMenu(null),{});
    const props=contextMenu(()=>events.push("open"));
    if(OS!=="web"){assert.deepEqual(props,{});continue;}
    props.onContextMenu({preventDefault:()=>events.push("prevent"),stopPropagation:()=>events.push("stop")});
    assert.deepEqual(events,["prevent","stop","open"]);
  }
});

const target={hostId:"remote",agentId:"6ddaa92c-d4b0-4584-b614-14a1423c4c47"};
const ready={owner:"paseo",status:"ready"};
function mount(check,result,{compact=false,busy=false}={}){
  const calls=[];
  let state,mounted=false,saving=false,refreshes=0;
  const jsx=(type,props)=>({type,...props});
  const {ReleaseControl}=load("release.tsx",{
    "react/jsx-runtime":{jsx,jsxs:jsx},
    react:{useState:()=>[state,value=>{state=value;}],useEffect(fn){if(!mounted){mounted=true;fn();}}},
    "react-native":{Pressable:"Pressable",Text:"Text"},
    "@getpaseo/plugin/client/ui":{Icon:"Icon"},
    "@getpaseo/plugin/client":{useRpc:rpc=>async input=>{
      calls.push(rpc.input.parse(input));
      const answer=input.action==="check"?check:result;
      if(answer instanceof Error)throw answer;
      return rpc.output.parse(answer);
    }},
    "../shared/release":{release},
  });
  const render=()=>ReleaseControl({...target,layout:{compact},theme:{colors:{}},busy,saving,
    onSaving:value=>{saving=value;},onRefresh:()=>refreshes++});
  assert.equal(render().disabled,true);
  return {render,calls,refreshes:()=>refreshes};
}

test("both layouts check first, then release only the selected idle Paseo session",async()=>{
  for(const compact of [true,false]){
    const {render,calls}=mount(ready,{owner:"none",status:"released"},{compact});
    await Promise.resolve();
    assert.deepEqual(calls,[{...target,action:"check"}]);
    const button=render();
    assert.equal(button.style({}).minHeight,compact?44:34);
    assert.equal(button.disabled,false);
    assert.match(button.accessibilityLabel,/释放占用 · PaseoX 占用/);
    const pending=button.onPress();
    assert.equal(render().disabled,true);
    await pending;
    assert.deepEqual(calls,[{...target,action:"check"},{...target,action:"release"}]);
    assert.match(render().accessibilityLabel,/已释放占用/);
  }
});

test("busy, native, unowned and unreadable sessions never send a release",async()=>{
  for(const [check,busy,pattern] of [
    [ready,true,/任务受保护/],
    [{owner:"paseo",status:"busy",reason:"等待审批"},false,/任务受保护 · 等待审批/],
    [{owner:"codex",status:"unavailable"},false,/原生 Codex 占用/],
    [{owner:"none",status:"unavailable"},false,/未占用/],
    [new Error("private"),false,/占用来源未知 · 读取失败/],
  ]){
    const {render,calls,refreshes}=mount(check,null,{busy});
    await Promise.resolve();
    const row=render();
    assert.match(row.accessibilityLabel,pattern);
    assert.doesNotMatch(row.accessibilityLabel,/释放占用|private/);
    if(!row.disabled){await row.onPress();assert.equal(refreshes(),1);}
    assert.deepEqual(calls,[{...target,action:"check"}]);
  }
});

test("honor host refusal or a lost response after a successful check",async()=>{
  for(const [result,pattern] of [
    [{owner:"paseo",status:"busy",reason:"开始运行"},/任务受保护 · 开始运行/],
    [new Error("private"),/释放结果未确认/],
  ]){
    const {render}=mount(ready,result);
    await Promise.resolve();
    await render().onPress();
    assert.match(render().accessibilityLabel,pattern);
    assert.doesNotMatch(render().accessibilityLabel,/已释放占用|private/);
  }
});
