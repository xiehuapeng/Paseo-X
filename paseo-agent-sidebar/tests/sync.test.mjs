import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import { z } from "zod";
import { codexArchiveRows, readSync, syncDirectory, syncMonitor } from "../server/sync.ts";
import * as sync from "../shared/sync.ts";
import { archives, view } from "../shared/manage.ts";
import * as manage from "../shared/manage.ts";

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

test("Codex archives persist independently and yield to every manual agent marker",t=>{
  const {dir,write}=fixture(t);
  const path=join(dir,"state.json");
  const save=codexArchives=>writeFileSync(path,JSON.stringify({codexArchives}));
  const entry={threadId:"private-thread",name:"会话",at:"2026-12-23T11:10:11.000Z"};
  const manual=["hidden","archive","trash"].map(bucket=>({id:bucket,kind:"agent",bucket}));
  manual.push({kind:"project",id:"a",bucket:"hidden"});
  const rows=()=>codexArchiveRows("laptop",manual,dir);
  assert.deepEqual(rows(),[]);
  writeFileSync(path,'{"bound":[]}');
  assert.deepEqual(rows(),[]);
  save({a:entry,hidden:entry,archive:entry,trash:entry});
  write({finished:1,errors:{host:"offline"}});
  const before=readFileSync(path);
  const row={hostId:"laptop",kind:"agent",id:"a",bucket:"archive",name:entry.name,at:entry.at,source:"codex"};
  assert.deepEqual(rows(),[row]);
  assert.deepEqual(archives.output.parse({rows:rows()}),{rows:[row]});
  assert.deepEqual(view.output.parse({items:rows()}).items,[{hostId:"laptop",kind:"agent",id:"a",bucket:"archive"}]);
  assert.deepEqual(readFileSync(path),before);
  save({});
  assert.deepEqual(rows(),[]);
});

test("sidebar RPC forwards Codex markers and checks from the owning host only",async t=>{
  const source=readFileSync(new URL("../server/manage.ts",import.meta.url),"utf8");
  const {outputText}=ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const local=fixture(t),peer=fixture(t),require=createRequire(import.meta.url);
  const report={finished:Date.now()/1000,watch:true,errors:{}};
  local.write({...report,codexChecks:{a:"matched"}});
  peer.write({...report,codexChecks:{a:"review"}});
  writeFileSync(join(peer.dir,"state.json"),JSON.stringify({
    codexArchives:{b:{threadId:"private",at:"2026-12-23T11:10:11Z",name:"已归档"}},
  }));
  function load(hostId,dir,remote){
    const api={};
    const client=id=>({
      connect:async()=>{},close:async()=>{},getLastServerInfoMessage:()=>({serverId:id}),
      fetchAgents:async()=>({entries:[],pageInfo:{hasMore:false}}),
      listArchivedWorkspaces:async()=>({workspaces:[],hasMore:false}),
      async invokePluginRpc(plugin,method,input){
        assert.equal(plugin,"paseo-agent-sidebar");
        assert.equal(id,"peer");
        const [rpc,handler]=method===view.name?[view,remote.listView]:[archives,remote.listArchive];
        assert.equal(method,rpc.name);
        return rpc.output.parse(await handler(rpc.input.parse(input)));
      },
    });
    const modules={
      "./hosts":{hosts:()=>({peers:remote?[{id:"peer"}]:[]}),localEndpoint:()=>hostId,endpoint:p=>p.id},
      "./shelf":{readShelf:()=>[]},"../shared/manage":manage,
      "./sync":{readSync:()=>readSync(dir),codexArchiveRows:(id,manual)=>codexArchiveRows(id,manual,dir)},
      "@getpaseo/client/node":{createHostClient:client},
    };
    new Function("exports","require",outputText)(api,k=>k.startsWith("node:")?require(k):modules[k]);
    return api;
  }
  const hostId="peer",server=load(hostId,peer.dir),proxy=load("local",local.dir,server);
  assert.deepEqual(view.output.parse(await proxy.listView({hostId:"local"})).codexChecks,{a:"matched"});
  const result=view.output.parse(await proxy.listView({hostId}));
  assert.deepEqual(result.codexChecks,{a:"review"});
  assert.deepEqual(result.items,[{hostId,kind:"agent",id:"b",bucket:"archive",provider:undefined}]);
  const {rows}=archives.output.parse(await proxy.listArchive({hostId}));
  assert.equal(rows[0].source,"codex");
  assert.ok(!JSON.stringify(rows).includes("private"));
  await assert.rejects(server.manageItem({hostId,kind:"agent",id:"b",action:"preview"}),/在 Codex 中恢复/);
});

test("a recent successful host report alone can supply Codex checks",t=>{
  const {dir,write}=fixture(t);
  const codexChecks={a:"matched",b:"review",c:"settling",d:"pending",e:"retry",f:"busy"};
  const base={watch:true,finished:2000,errors:{},codexChecks};
  write(base);
  assert.deepEqual(view.output.parse({items:[],...readSync(dir,2100)}).codexChecks,codexChecks);
  assert.equal(readSync(dir,2301).codexChecks,undefined);
  for(const extra of [{errors:{host:"offline"}},{healthErrors:{codex:"private"}},{watch:undefined},
    {codexChecks:undefined},{codexChecks:{a:"unknown"}}]) {
    write({...base,...extra});
    assert.equal(readSync(dir,2100).codexChecks,undefined);
  }
});

test("Codex badges follow only fresh, host-specific reads and clear on failure or expiry",async()=>{
  const source=readFileSync(new URL("../client/sidebar.tsx",import.meta.url),"utf8");
  const {outputText}=ts.transpileModule(source+"\nexport {Session,useShelf};",{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  let cursor=0,started=false,stop,poll,provider="codex";
  const state=[], timers=new Map(), replies={};
  const jsx=(type,props)=>({type,...props});
  const modules={
    zod:{z},"@getpaseo/plugin":{defineSettings:s=>s},"../shared/sync":sync,"../shared/manage":{view},
    "react/jsx-runtime":{jsx,jsxs:jsx},"react-native":{Text:"Text"},
    react:{
      useMemo:fn=>fn(),useEffect:fn=>{if(!started){stop=fn();started=true;}},
      useState(initial){const n=cursor++;return [state[n]??=initial,v=>state[n]=typeof v==="function"?v(state[n]):v];},
    },
    "@getpaseo/plugin/client":{
      useAgent:(_,select)=>select({provider,labels:{nativeSync:"matched"},metadata:{},title:"A"}),
      useRpc:()=>async({hostId})=>view.output.parse(replies[hostId]),
    },
  };
  const api={};
  new Function("exports","require","setTimeout","clearTimeout","setInterval","clearInterval",outputText)(
    api,k=>modules[k],(fn,ms)=>{timers.set(fn,ms);return fn;},fn=>timers.delete(fn),fn=>{poll=fn;},()=>{});
  const hosts=["one","two"].map(serverId=>({serverId,status:"online"}));
  const render=()=>{cursor=0;return api.useShelf(hosts,0).checks;};
  const row=codexCheck=>JSON.stringify(api.Session({agent:{id:"a"},theme:{colors:{}},codexCheck}));
  const syncState={status:"ok",lastSuccess:Date.now()/1000};
  replies.one={items:[],sync:syncState,codexChecks:{a:"matched"}};
  replies.two={items:[],sync:syncState,codexChecks:{a:"review"}};
  assert.doesNotMatch(row(render().one?.a),/✓/);
  await Promise.resolve();
  assert.match(row(render().one.a),/最终答复一致/);
  assert.match(row(render().two.a),/待核对/);
  delete replies.one;
  poll();
  await Promise.resolve();
  assert.doesNotMatch(row(render().one.a),/✓/);
  assert.equal(timers.size,1);
  for(const timeout of timers.keys())timeout();
  assert.equal(render().two.a,undefined);
  replies.two={items:[],sync:syncState};
  poll();
  await Promise.resolve();
  assert.doesNotMatch(row(render().two.a),/✓/);
  provider="dsh";
  assert.match(row(undefined),/最近核对的用户消息序列一致/);
  stop();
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
