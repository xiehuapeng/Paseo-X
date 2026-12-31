import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { z } from "zod";

const raw="[System Error] workspace routing discovery failed\n\ncode: other";

function install(){
  const source=readFileSync(new URL("../client/model-error.tsx",import.meta.url),"utf8");
  const {outputText}=ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  let open=false;
  const jsx=(type,props)=>({type,...props});
  const modules={
    zod:{z},react:{useState:()=>[open,value=>{open=value;}]},
    "react/jsx-runtime":{jsx,jsxs:jsx},"react-native":{Pressable:"Pressable",View:"View",Text:"Text"},
    "@getpaseo/plugin/client/ui":{Icon:"Icon"},
  };
  const api={},client={};
  new Function("exports","require",outputText)(api,key=>modules[key]);
  const close=api.addModelError({
    addTimelineRenderer(value){client.renderer=value;return ()=>delete client.renderer;},
    addTimelineTransformer(value){client.transformer=value;return ()=>delete client.transformer;},
  });
  return {client,close};
}

test("saved and live provider connection failures get a hint with the original diagnostic",async()=>{
  const {client,close}=install();
  const {renderer,transformer}=client;
  assert.equal(transformer.query.itemType,"assistant_message");
  for(const phase of ["complete","streaming"]){
    for(const text of [raw,"[System Error] stream disconnected before completion: idle timeout waiting for SSE"]){
      const item=Object.freeze({type:"assistant_message",text});
      const [card]=transformer.transform({phase,item}).items;
      assert.equal(card.kind,renderer.kind);
      assert.equal(card.version,renderer.version);
      assert.equal(renderer.schema.parse(card.data),text);
      const render=()=>renderer.Component({item:card,theme:{colors:{}},layout:{compact:false}}).children;
      const [button,details]=render();
      assert.match(button.children[0].children,/模型连接失败.*重试/);
      assert.equal(details,false);
      button.onPress();
      assert.equal(render()[1].children,text);
      assert.equal(render()[1].selectable,true);
      render()[0].onPress();
    }
  }
  await close();
  assert.deepEqual(client,{});
});

test("a provider reply, a quoted error, history failures and arbitrary errors are not connection failures",()=>{
  const {client}=install();
  for(const item of [
    {text:raw,messageId:"msg_1"}, {text:"说明\n"+raw}, {text:raw.replace(" failed"," failed because the directory is missing")},
    {text:"[System Error] Conversation history could not be saved: storage"},
    {text:"[System Error] authorization required\n\ncode: other"},
  ]){
    assert.equal(client.transformer.transform({phase:"complete",item:{type:"assistant_message",...item}}),undefined);
  }
});
