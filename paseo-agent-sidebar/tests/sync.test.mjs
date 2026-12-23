import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { readSync, syncDirectory, syncMonitor } from "../server/sync.ts";
import * as sync from "../shared/sync.ts";
import { view } from "../shared/manage.ts";

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"paseo-sync-"));
  t.after(()=>rmSync(dir,{recursive:true}));
  const write=data=>writeFileSync(join(dir,"status.json"),typeof data==="string"?data:JSON.stringify(data));
  return {dir,write};
}

test("legacy and isolated hosts never share a sync report",t=>{
  const {dir}=fixture(t);
  const legacy=join(dir,"PaseoSetup","sync");
  const env={LOCALAPPDATA:dir};
  assert.equal(syncDirectory(env,dir),join(dir,".paseo","paseo-x","native-sync"));
  mkdirSync(legacy,{recursive:true});
  writeFileSync(join(legacy,"state.json"),"{}");
  assert.equal(syncDirectory(env,dir),legacy);
  const home=join(dir,"other");
  assert.equal(syncDirectory({...env,PASEO_HOME:home},dir),join(home,"paseo-x","native-sync"));
  assert.equal(syncDirectory({...env,PASEO_X_SYNC_STATE:home},dir),home);
});

test("sidebar reports only host health and last successful time",t=>{
  const {dir,write}=fixture(t);
  assert.deepEqual(readSync(dir),{});
  assert.deepEqual(view.output.parse({items:[]}),{items:[]});
  write("\0".repeat(1990));
  assert.equal(readSync(dir).health.status,"unreadable");
  const base={watch:true,finished:2000,errors:{"codex:private":"secret"},items:{private:"review"}};
  write(base);
  assert.deepEqual(readSync(dir,2100).health,{status:"ok",lastSuccess:2000});
  assert.equal(readSync(dir,2301).health.status,"stale");
  write({...base,recoveredAt:1940});
  assert.equal(readSync(dir,2100).health.status,"recovered");
  for(const name of ["host","state","storage","codex"]) {
    write({...base,healthErrors:{[name]:"secret"},lastSuccess:1700});
    const result=view.output.parse({items:[],sync:readSync(dir,2010).health});
    assert.deepEqual(result.sync,{status:name==="codex"?"partial":name,lastSuccess:1700});
  }
});

test("notify once per persistent watch failure, re-arm after recovery",async t=>{
  const {dir,write}=fixture(t), sent=[];
  const monitor=syncMonitor({send:async msg=>{sent.push(msg);return {status:"sent"}}},dir,()=>({label:"studio"}));
  const check=async n=>{for(let i=0;i<n;i++) await monitor()};
  write({finished:1,errors:{host:"offline"}});
  await check(4);
  write({finished:1,watch:false,errors:{}});
  await check(4);
  const now=Date.now()/1000;
  write({finished:now,watch:true,errors:{host:"private"}});
  await check(2);
  assert.equal(sent.length,0);
  await check(4);
  assert.equal(sent.length,1);
  assert.equal(sent[0].body,"studio · 同步服务连接失败");
  write({finished:now,watch:true,errors:{}});
  await check(1);
  write("\0");
  await check(4);
  assert.equal(sent.length,2);
  write({finished:now,watch:true,errors:{}});
  await check(1);
  write({finished:now-400,watch:true,errors:{}});
  await check(3);
  assert.equal(sent[2].body,"studio · 同步超时");
});

test("per-session counts aggregate separately and do not trigger alerts",t=>{
  const {dir,write}=fixture(t);
  write({finished:2000,watch:true,errors:{},writerBusy:1,
    counts:{codex:{busy:2,review:1,matched:4},agydesktop:{retry:2,busy:1},dsh:{retry:1}}});
  assert.deepEqual(view.output.parse({items:[],sync:readSync(dir,2010).health}).sync,{
    status:"ok",lastSuccess:2000,pending:{busy:2,writerBusy:1,retry:3,review:1},
  });
});

test("compact and desktop summary prioritize a failing host and expand on tap",()=>{
  const source=readFileSync(new URL("../client/sync.tsx",import.meta.url),"utf8");
  const {outputText}=ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  let open=false,refreshes=0;
  const jsx=(type,props)=>({type,...props});
  const modules={
    "react/jsx-runtime":{jsx,jsxs:jsx},react:{useState:()=>[open,v=>{open=v}]},
    "react-native":{Pressable:"Pressable",View:"View",Text:"Text"},
    "@getpaseo/plugin/client/ui":{Icon:"Icon",ScrollView:"ScrollView"},"../shared/sync":sync,
  };
  const api={};
  new Function("exports","require",outputText)(api,k=>modules[k]);
  const hosts=["a","b"].map(serverId=>({serverId,status:"online",label:serverId}));
  const byHost={a:{sync:{status:"ok",lastSuccess:100}},b:{sync:{status:"state",lastSuccess:60}}};
  for(const compact of [true,false]) {
    open=false;
    const render=()=>api.SyncSummary({hosts,byHost,errors:{},refresh:()=>refreshes++,
      theme:{colors:{statusWarning:"orange",foregroundMuted:"grey"}},layout:{compact}});
    const [button,hidden]=render().children;
    assert.equal(hidden,false);
    assert.match(button.accessibilityLabel,/同步状态损坏 b/);
    assert.equal(button.children[0].color,"orange");
    button.onPress();
    assert.equal(render().children[1].children.length,1);
  }
  assert.equal(refreshes,2);
  const render=(props={})=>api.SyncSummary({hosts,byHost,errors:{},refresh:()=>{},
    theme:{colors:{statusWarning:"orange",foregroundMuted:"grey"}},layout:{compact:true},...props});
  assert.match(render({errors:{a:true}}).children[0].accessibilityLabel,/主机状态未刷新 a/);
  assert.match(render({byHost:{},hosts:[{...hosts[1],status:"offline"}]}).children[0].accessibilityLabel,/主机离线 b/);
  open=false;
  byHost.a.sync.pending={busy:0,writerBusy:1,retry:2,review:1};
  const single={hosts:[hosts[0]]};
  assert.doesNotMatch(JSON.stringify(render(single)),/待重试/);
  render(single).children[0].onPress();
  assert.match(JSON.stringify(render(single)),/原生写入占用 1 · 待重试 2 · 待核对 1/);
});
