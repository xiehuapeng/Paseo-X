import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { EventEmitter, once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import { z } from "zod";
import { nativeArchiveRows, readSync, syncDirectory, syncMonitor, watchHistory } from "../server/sync.ts";
import * as sync from "../shared/sync.ts";
import { archives, view } from "../shared/manage.ts";
import * as manage from "../shared/manage.ts";

const activity={a:{epoch:"test",seq:14,lastUserMessageAt:"2026-12-28T06:04:51.000Z",
  lastActivityAt:"2026-12-28T06:12:16.000Z"}};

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

test("native archives persist independently and yield to every manual agent marker",t=>{
  const {dir,write}=fixture(t);
  const path=join(dir,"state.json");
  const save=(codexArchives,agyArchives)=>writeFileSync(path,JSON.stringify({codexArchives,agyArchives}));
  const entry={threadId:"private-thread",name:"会话",at:"2026-12-23T11:10:11.000Z"};
  const manual=["hidden","archive","trash"].map(bucket=>({id:bucket,kind:"agent",bucket}));
  manual.push({kind:"project",id:"a",bucket:"hidden"});
  const rows=()=>nativeArchiveRows("laptop",manual,dir);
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
  save({a:entry},{b:entry,hidden:entry,archive:entry,trash:entry});
  const agy={...row,id:"b",source:"agydesktop"};
  assert.deepEqual(rows(),[row,agy]);
  save(undefined,{b:entry});
  assert.deepEqual(rows(),[agy]);
  save({});
  assert.deepEqual(rows(),[]);
});

test("sidebar RPC forwards native markers and checks from the owning host only",async t=>{
  const source=readFileSync(new URL("../server/manage.ts",import.meta.url),"utf8");
  const {outputText}=ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const local=fixture(t),peer=fixture(t),require=createRequire(import.meta.url);
  const report={finished:Date.now()/1000,watch:true,errors:{}};
  local.write({...report,codexChecks:{a:"matched"},codexActivity:activity});
  const doubaoGaps={a:{noQuestion:18,noReply:0,scheduled:true}};
  peer.write({...report,codexChecks:{a:"review"},doubaoPartial:["a"],doubaoGaps});
  writeFileSync(join(peer.dir,"state.json"),JSON.stringify({
    codexArchives:{b:{threadId:"private",at:"2026-12-23T11:10:11Z",name:"已归档"}},
    agyArchives:{c:{threadId:"private-agy",at:"2026-12-24T11:10:11Z",name:"反重力会话"}},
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
      "./sync":{readSync:()=>readSync(dir),nativeArchiveRows:(id,manual)=>nativeArchiveRows(id,manual,dir)},
      "@getpaseo/client/node":{createHostClient:client},
    };
    new Function("exports","require",outputText)(api,k=>k.startsWith("node:")?require(k):modules[k]);
    return api;
  }
  const hostId="peer",server=load(hostId,peer.dir),proxy=load("local",local.dir,server);
  assert.deepEqual(view.output.parse(await proxy.listView({hostId:"local"})).codexChecks,{a:"matched"});
  assert.deepEqual(view.output.parse(await proxy.listView({hostId:"local"})).codexActivity,activity);
  const result=view.output.parse(await proxy.listView({hostId}));
  assert.equal(result.codexActivity,undefined);
  assert.deepEqual(result.codexChecks,{a:"review"});
  assert.deepEqual(result.doubaoPartial,["a"]);
  assert.deepEqual(result.doubaoGaps,doubaoGaps);
  assert.deepEqual(result.items,["b","c"].map(id=>({hostId,kind:"agent",id,bucket:"archive",provider:undefined})));
  const legacy=archives.output.parse(await proxy.listArchive({hostId}));
  assert.deepEqual(legacy.rows.map(r=>r.source),["codex"]);
  const {rows}=archives.output.parse(await proxy.listArchive({hostId,includeAgy:true}));
  assert.deepEqual(rows.map(r=>r.source),["agydesktop","codex"]);
  assert.ok(!JSON.stringify(rows).includes("private"));
  await assert.rejects(server.manageItem({hostId,kind:"agent",id:"b",action:"preview"}),/在 Codex 中恢复/);
  await assert.rejects(server.manageItem({hostId,kind:"agent",id:"c",action:"preview"}),/在 反重力 中恢复/);
});

test("history subscription follows atomic report replacement and manual checks even at the same cursor",async t=>{
  const {dir,write}=fixture(t);
  const report={finished:Date.now()/1000,watch:true,errors:{},codexChecks:{a:"matched"},codexActivity:activity};
  write({...report,errors:{storage:"busy"}});
  assert.equal(readSync(dir).codexActivity,undefined);
  assert.equal(readSync(dir,report.finished+301).codexActivity,undefined);
  write(report);
  const events=new EventEmitter();
  const received=[];
  const stop=watchHistory(async event=>{received.push(event);events.emit("sent");},dir,25);
  t.after(stop);
  assert.deepEqual(received,[{activity,manual:undefined}]);
  async function replace(value) {
    const sent=once(events,"sent",{signal:AbortSignal.timeout(3500)});
    writeFileSync(join(dir,"status.tmp"),JSON.stringify(value));
    renameSync(join(dir,"status.tmp"),join(dir,"status.json"));
    await sent;
  }
  await replace({...report,manualSync:{id:11,ok:true}});
  assert.deepEqual(received.at(-1),{activity,manual:11});
  const later={a:{...activity.a,seq:20}};
  await replace({...report,codexActivity:later,manualSync:{id:11,ok:true}});
  assert.deepEqual(received.at(-1),{activity:later,manual:11});
  const combined={...later,agy:{...activity.a,epoch:"agy-epoch",seq:2}};
  await replace({...report,codexActivity:combined,codexChecks:{a:"matched",agy:"matched"}});
  assert.deepEqual(received.at(-1).activity,combined);
  const agyUpdate={...combined,agy:{...combined.agy,seq:3}};
  await replace({...report,codexActivity:agyUpdate,codexChecks:{a:"matched",agy:"matched"}});
  assert.deepEqual(received.at(-1).activity,agyUpdate);
});

test("a recent successful host report alone can supply Codex checks",t=>{
  const {dir,write}=fixture(t);
  const codexChecks={a:"matched",b:"review",c:"settling",d:"pending",e:"retry",f:"busy"};
  const base={watch:true,finished:2000,errors:{},codexChecks,doubaoGaps:{b:{noQuestion:1,noReply:0,scheduled:true}}};
  write(base);
  assert.deepEqual(view.output.parse({items:[],...readSync(dir,2100)}).codexChecks,codexChecks);
  assert.equal(readSync(dir,2301).codexChecks,undefined);
  assert.equal(readSync(dir,2301).doubaoGaps,undefined);
  for(const extra of [{errors:{host:"offline"}},{healthErrors:{codex:"private"}},{watch:undefined},
    {codexChecks:undefined},{codexChecks:{a:"unknown"}}]) {
    write({...base,...extra});
    assert.equal(readSync(dir,2100).codexChecks,undefined);
    assert.equal(readSync(dir,2100).doubaoGaps,undefined);
  }
});

function shelfFixture(status="idle"){
  const source=readFileSync(new URL("../client/sidebar.tsx",import.meta.url),"utf8");
  const {outputText}=ts.transpileModule(source+"\nexport {Session,useShelf,verifiedActivity};",{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  let cursor=0,interval,provider="codex";
  const state=[], effects=[], timers=new Map(), replies={}, requests=[], views=[];
  const jsx=(type,props)=>({type,...props});
  const modules={
    zod:{z},"@getpaseo/plugin":{defineSettings:s=>s},"../shared/sync":sync,"../shared/manage":manage,
    "react/jsx-runtime":{jsx,jsxs:jsx},"react-native":{Text:"Text"},
    react:{
      useMemo:fn=>fn(),useRef:value=>state[cursor++]??={current:value},
      useEffect(fn,deps){
        const n=cursor++;
        if(effects[n]?.deps.every((d,i)=>d===deps[i]))return;
        effects[n]?.stop();
        effects[n]={deps,stop:fn()};
      },
      useState(initial){const n=cursor++;return [state[n]??=initial,v=>state[n]=typeof v==="function"?v(state[n]):v];},
    },
    "@getpaseo/plugin/client":{
      useAgent:(_,select)=>select({provider,status,labels:{nativeSync:"matched"},metadata:{},title:"A"}),
      useRpc:rpc=>rpc===view?async({hostId})=>{
        views.push(hostId);
        return view.output.parse(replies[hostId]);
      }:input=>new Promise((resolve,reject)=>requests.push({input,resolve,reject})),
    },
  };
  const api={};
  new Function("exports","require","setTimeout","clearTimeout","setInterval","clearInterval",outputText)(
    api,k=>modules[k],(fn,ms)=>{timers.set(fn,ms);return fn;},fn=>timers.delete(fn),(fn,ms)=>{
      assert.equal(ms,90000);interval=fn;
    },()=>{});
  const hosts=["one","two"].map(serverId=>({serverId,status:"online"}));
  const shelf=()=>{cursor=0;return api.useShelf(hosts,0);};
  const row=codexCheck=>JSON.stringify(api.Session({agent:{id:"a"},theme:{colors:{}},codexCheck}));
  const syncState={status:"ok",lastSuccess:Date.now()/1000};
  replies.one={items:[],sync:syncState,codexChecks:{a:"matched"}};
  replies.two={items:[],sync:syncState,codexChecks:{a:"review"}};
  return {shelf,row,hosts,replies,views,timers,requests,syncState,verifiedActivity:api.verifiedActivity,poll:()=>interval(),
    stop:()=>effects.forEach(e=>e.stop()),setProvider:p=>{provider=p;}};
}

test("native activity supersedes metadata-only updates but never a newer live turn",()=>{
  const {verifiedActivity}=shelfFixture();
  const host={sync:{lastSuccess:Date.parse("2026-12-28T06:30:00Z")/1000},codexActivity:activity};
  const a={provider:"codex",id:"a",updatedAt:"2026-12-28T06:27:00Z",status:"idle"};
  assert.deepEqual(verifiedActivity(a,host),activity.a);
  assert.deepEqual(verifiedActivity({...a,provider:"agydesktop"},host),activity.a);
  assert.equal(verifiedActivity({...a,provider:"agydesktop",status:"running"},host),undefined);
  assert.equal(verifiedActivity({...a,status:"running"},host),undefined);
  assert.equal(verifiedActivity({...a,updatedAt:"2026-12-28T06:32:00Z"},host),undefined);
  assert.equal(verifiedActivity({...a,provider:"doubao"},host),undefined);
  assert.equal(verifiedActivity(a,{}),undefined);
});

test("execution errors and history sync failures remain distinct, even on a matched thread",()=>{
  const failed=shelfFixture("error").row;
  assert.match(failed("matched"),/运行出错/);
  assert.doesNotMatch(failed("matched"),/✓|历史同步失败/);
  assert.match(failed("retry"),/历史同步失败/);
  assert.match(failed("retry"),/运行出错/);
  assert.match(shelfFixture().row("retry"),/历史同步失败/);
  assert.doesNotMatch(shelfFixture().row("retry"),/运行出错/);
});

test("Codex and Antigravity badges require fresh host-specific reads and clear on failure or expiry",async()=>{
  const {shelf,row,replies,timers,syncState,poll,stop,setProvider}=shelfFixture();
  const render=()=>shelf().checks;
  assert.doesNotMatch(row(render().one?.a),/✓/);
  await Promise.resolve();
  assert.match(row(render().one.a),/最终答复一致/);
  assert.match(row(render().two.a),/待核对/);
  setProvider("agydesktop");
  assert.match(row(render().one.a),/最近一轮的最终答复一致/);
  assert.match(row(render().two.a),/待核对/);
  assert.doesNotMatch(row(undefined),/✓/);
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
  setProvider("dsh");
  assert.match(row(undefined),/最近核对的用户消息序列一致/);
  stop();
});

test("manual sync runs once per online host, follows the same request and refreshes each completed view",async()=>{
  const {shelf,hosts,replies,requests,views,poll,stop}=shelfFixture();
  hosts.push({serverId:"three",status:"offline"});
  const {syncAll}=shelf();
  await Promise.resolve();
  assert.deepEqual(views,["one","two"]);
  poll();
  assert.equal(requests.length,0);
  syncAll();
  syncAll();
  await Promise.resolve();
  assert.deepEqual(requests.map(r=>r.input),[{hostId:"one"},{hostId:"two"}]);
  assert.deepEqual(shelf().checks,{});
  assert.deepEqual(shelf().manual,{one:"pending",two:"pending"});
  requests[0].resolve({state:"pending",requestId:37});
  await Promise.resolve();
  assert.deepEqual(requests[2].input,{hostId:"one",requestId:37});
  const marker={hostId:"one",kind:"agent",id:"archived",bucket:"archive"};
  replies.one.items=[marker];
  replies.one.codexChecks={a:"busy",b:"matched"};
  requests[2].resolve({state:"done"});
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(views.slice(4),["one"]);
  assert.deepEqual(shelf().markers,[marker]);
  assert.deepEqual(shelf().checks,{one:replies.one.codexChecks});
  assert.deepEqual(shelf().manual,{one:"done",two:"pending"});
  shelf().syncAll();
  assert.equal(requests.length,3);
  requests[1].resolve({state:"unavailable"});
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(views.slice(4),["one","two"]);
  assert.equal(shelf().manual.two,"unavailable");
  assert.deepEqual(shelf().checks.two,{});
  poll();
  assert.equal(requests.length,3);
  stop();
});

test("losing one host during sync keeps the other host's request and drops late polls",async()=>{
  const {shelf,hosts,requests,views,stop}=shelfFixture();
  shelf().syncAll();
  hosts[0].status="offline";
  shelf();
  requests[0].resolve({state:"pending",requestId:3});
  requests[1].resolve({state:"done"});
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(requests.length,2);
  assert.deepEqual(shelf().manual,{two:"done"});
  assert.deepEqual(views,["one","two","two"]);
  shelf().syncAll();
  assert.deepEqual(requests[2].input,{hostId:"two"});
  stop();
});

test("manual sync handles host failures and ignores late results after timeout or unmount",async()=>{
  const {shelf,requests,timers,views,stop}=shelfFixture();
  shelf().syncAll();
  requests[0].reject(Error("transport"));
  await Promise.resolve();
  const expired=[...timers.keys()].find(fn=>timers.get(fn)===90000);
  expired();
  assert.deepEqual(shelf().manual,{one:"failed",two:"timeout"});
  shelf().syncAll();
  requests[1].resolve({state:"pending",requestId:42});
  requests[2].resolve({state:"failed"});
  await Promise.resolve();
  assert.equal(requests.length,4);
  assert.deepEqual(shelf().manual,{one:"failed",two:"pending"});
  stop();
  const reads=views.length;
  requests[3].resolve({state:"done"});
  await Promise.resolve();
  assert.equal(views.length,reads);
  assert.equal(timers.size,0);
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

test("豆包按导出情况分别统计，过期后不保留单条核对结果",t=>{
  const {dir,write}=fixture(t);
  write({finished:2000,watch:true,errors:{},codexChecks:{verified:"matched",incomplete:"review"},
    doubaoPartial:["incomplete"],counts:{codex:{review:1},doubao:{matched:1,review:2,partial:1,unreadable:1,empty:2}}});
  const {health,codexChecks,doubaoPartial}=readSync(dir,2010);
  assert.deepEqual(view.output.parse({items:[],sync:health}).sync.pending,
    {busy:0,writerBusy:0,retry:0,review:3,partial:1,unreadable:1,empty:2});
  assert.equal(codexChecks.verified,"matched");
  assert.deepEqual(doubaoPartial,["incomplete"]);
  assert.equal(readSync(dir,2400).codexChecks,undefined);
  assert.equal(readSync(dir,2400).doubaoPartial,undefined);
});

test("豆包原文不全仅细分当前主机的待核对状态，兼容旧主机",async()=>{
  const {shelf,row,replies,stop,setProvider}=shelfFixture();
  setProvider("doubao");
  replies.one.codexChecks={a:"review",b:"retry"};
  replies.one.doubaoPartial=["a","b"];
  shelf();
  await Promise.resolve();
  const {checks}=shelf();
  assert.match(row(checks.one.a),/原文不全/);
  assert.match(row(checks.one.b),/待重试/);
  assert.match(row(checks.two.a),/待核对/);
  stop();
});

test("豆包按实际单边记录显示问答数量，不能将任务数当轮数",async()=>{
  const {shelf,row,replies,stop,setProvider,poll}=shelfFixture();
  setProvider("doubao");
  replies.one.codexChecks={a:"review",b:"review",c:"review",d:"retry",e:"review"};
  replies.one.doubaoPartial=["a","b","c","d","e"];
  replies.one.doubaoGaps={
    a:{noQuestion:18,noReply:0,scheduled:true},b:{noQuestion:69,noReply:35,scheduled:false},
    c:{noQuestion:0,noReply:1,scheduled:false},d:{noQuestion:1,noReply:0,scheduled:false},
    e:{noQuestion:0,noReply:0,scheduled:true},
  };
  shelf();
  await Promise.resolve();
  const {checks}=shelf();
  assert.match(row(checks.one.a),/含定时任务，仅回复 18/);
  assert.match(row(checks.one.b),/仅问 35 · 仅答 69/);
  assert.match(row(checks.one.c),/仅提问 1/);
  assert.match(row(checks.one.d),/待重试/);
  assert.match(row(checks.one.e),/原文不全/);
  assert.match(row(checks.two.a),/待核对/);
  for(const check of Object.values(checks.one)) assert.doesNotMatch(row(check),/✓|仅回复 0|仅提问 0/);
  delete replies.one.doubaoGaps;
  poll();
  await Promise.resolve();
  assert.match(row(shelf().checks.one.a),/原文不全/);
  stop();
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
    const render=(manual={})=>api.SyncSummary({hosts,byHost,manual,errors:{},refresh:()=>refreshes++,
      theme:{dark:compact,colors:{statusWarning:"orange",foregroundMuted:compact?"#bbb":"grey"}},layout:{compact}});
    const [button,hidden]=render().children;
    assert.equal(hidden,false);
    assert.match(button.accessibilityLabel,/同步状态损坏 b/);
    assert.equal(button.children[0].color,"orange");
    button.onPress();
    assert.equal(render().children[1].children.length,1);
    const working=render({a:"pending",b:"failed"}).children[0];
    assert.match(working.accessibilityLabel,/同步中 a/);
    assert.equal(working.disabled,true);
    working.onPress();
    assert.match(render({b:"failed"}).children[0].accessibilityLabel,/手动同步失败 b/);
    assert.match(render({a:"timeout"}).children[0].accessibilityLabel,/手动同步超时 a/);
    assert.match(render({a:"unavailable"}).children[0].accessibilityLabel,/手动同步不可用 a/);
  }
  assert.equal(refreshes,2);
  const render=(props={})=>api.SyncSummary({hosts,byHost,manual:{},errors:{},refresh:()=>{},
    theme:{colors:{statusWarning:"orange",foregroundMuted:"grey"}},layout:{compact:true},...props});
  assert.match(render({errors:{a:true}}).children[0].accessibilityLabel,/主机状态未刷新 a/);
  assert.match(render({byHost:{},hosts:[{...hosts[1],status:"offline"}]}).children[0].accessibilityLabel,/主机离线 b/);
  open=false;
  byHost.a.sync.pending={busy:0,writerBusy:1,retry:2,review:1};
  const single={hosts:[hosts[0]]};
  assert.doesNotMatch(JSON.stringify(render(single)),/待重试/);
  render(single).children[0].onPress();
  assert.match(JSON.stringify(render(single)),/原生写入占用 1 · 待重试 2 · 待核对 1/);
  assert.match(JSON.stringify(render({...single,manual:{a:"pending"}})),/原生写入占用 1/);
  byHost.a.sync.pending={busy:0,writerBusy:0,retry:0,review:0,partial:3,unreadable:1,empty:2};
  assert.match(JSON.stringify(render(single)),/原文不全 3 · 导出失败 1 · 无文本 2/);
  assert.doesNotMatch(JSON.stringify(render(single)),/待核对/);
  open=false;
  delete byHost.a.sync.pending;
  render(single).children[0].onPress();
  byHost.a.sync.pending={busy:1,writerBusy:0,retry:0,review:0};
  assert.match(JSON.stringify(render({...single,manual:{a:"done"}})),/忙碌 1/);
});
