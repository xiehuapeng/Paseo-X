const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync,existsSync}=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {runInNewContext}=require('node:vm');
const {name}=require('./desktop-paste.cjs');
const {accepted,transform}=require('./desktop-quota.cjs');

function sourceBundle() {
  const file=process.env.PASEO_X_TEST_RENDERER;
  const local=process.env.LOCALAPPDATA;
  const files=file?[file]:local?[
    ...['Paseo','Paseo-Desktop-0.22.1'].map(dir=>
      join(local,'Programs',dir,'resources','app-dist','_expo','static','js','web',name)),
    ...['quota-0221-backup','history-0221-backup'].map(dir=>
      join(local,'PaseoSetup','Paseo-X',dir,name)),
  ]:[];
  for(const path of files) {
    if(!file && !existsSync(path)) continue;
    const source=readFileSync(path,'utf8');
    if(accepted.includes(createHash('sha256').update(source).digest('hex'))) return source;
    if(file) assert.fail('Expected the pinned Windows renderer or its paste/history overlays');
  }
}

// Evaluate just the installed Metro usage model and queries against fixture host I/O.
function usage(source,runtime) {
  const modules=new Map(Object.entries(runtime).map(([id,value])=>[Number(id),value]));
  for(const id of [2881,3071]) {
    const marker=source.indexOf('},'+id+',[');
    assert.ok(marker>=0,'missing module '+id);
    const start=source.lastIndexOf('__d(',marker);
    runInNewContext(source.slice(start,source.indexOf('\n',marker)),{
      __d(factory,key,deps) {
        const exports={};
        factory(null,n=>modules.get(n),null,null,null,exports,deps);
        modules.set(key,exports);
      },
    });
  }
  return modules.get(3071);
}

const agy={sourceId:'agy-desktop-usage',id:'agy-desktop-usage:local',report:{status:'available'},fetchedAt:'2026-01-01T00:00Z'};
const codex={...agy,id:'codex:account',sourceId:'codex'};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(source) {
  const calls=[],effects=[];
  let rows=[agy,codex],wait,query,mutation;
  const host={
    async invokePluginRpc(plugin,method,{action}) {
      calls.push([plugin,method,action]);
      await wait;
    },
    async listUsageReports({reportIds,forceRefresh},stream) {
      calls.push(['list',reportIds?.join()??'all',forceRefresh]);
      const next={...agy,fetchedAt:'2026-01-01T01:00Z'};
      const reports=[next,codex].filter(row=>!reportIds || reportIds.includes(row.id));
      reports.forEach(row=>stream?.(row));
      return {reports};
    },
  };
  const cache={
    getQueryData:()=>rows,
    getQueryState:()=>({dataUpdatedAt:123}),
    setQueryData(key,update,options) {
      assert.equal(key.join('/'),'usage/selected/reports');
      if(options) assert.equal(options.updatedAt,123);
      rows=update(rows);
    },
    async fetchQuery({queryFn}) {rows=await queryFn();},
  };
  const api=usage(source,{
    46:{useEffect:effect=>effects.push(effect)},
    367:{c:n=>Array(n).fill(Symbol.for('react.memo_cache_sentinel'))},
    561:{useSessionStore:select=>select({sessions:{selected:{}}})},
    606:{useHostRuntimeIsConnected:()=>true,useHostRuntimeClient:()=>host,useHosts:()=>[],
      getHostRuntimeStore:()=>({getClient:id=>id==='selected'?host:null})},
    668:{useQueryClient:()=>cache,useMutation:options=>({
      mutate:item=>{mutation=options.mutationFn(item).then(result=>options.onSuccess?.(result,item));},
    })},
    560:{useHostFeature:()=>false},381:{supportsUsageReports:()=>true},
    3072:{useUsageSetting:()=>({ready:true,enabled:true})},
    667:{useFetchQuery:options=>{query=options.queryFn;return {data:rows};}},
    640:{useTranslation:()=>({t:x=>x})},
  });
  return {
    api,calls,host,get rows(){return rows;},
    mount:()=>effects.map(effect=>effect()).find(Boolean),
    poll:()=>query(),
    refresh(view){view.refresh();return mutation;},
    hold(){const {promise,resolve}=Promise.withResolvers();wait=promise;return resolve;},
  };
}

const source=sourceBundle();
const rpc=action=>['paseo-agent-sidebar','sidebar.quota.view',action];
test('Windows usage overlay',{skip:!source && 'Set PASEO_X_TEST_RENDERER to the pinned 0.22.1 bundle'},async t=>{
  const patched=transform(source).toString();
  await t.test('opening refreshes only the displayed AGY account after the panel RPC',async()=>{
    const f=fixture(patched),release=f.hold();
    f.api.useHostUsage('selected');
    f.mount();
    assert.deepEqual(f.calls,[rpc('panel')]);
    release();
    await tick();
    assert.deepEqual(f.calls,[rpc('panel'),['list',agy.id,true]]);
    assert.equal(f.rows[0].fetchedAt,'2026-01-01T01:00Z');
    assert.equal(f.rows[1],codex);
  });
  await t.test('closing or changing host cancels the follow-up read',async()=>{
    const f=fixture(patched),release=f.hold();
    f.api.useHostUsage('selected');
    const close=f.mount();
    close();
    release();
    await tick();
    assert.deepEqual(f.calls,[rpc('panel')]);
  });
  await t.test('manual refresh all and AGY wait for the official lookup',async()=>{
    for(const row of [null,agy]) {
      const f=fixture(patched),release=f.hold();
      const view=row?f.api.useReportRefresh('selected',row):f.api.useHostUsage('selected');
      const done=f.refresh(view);
      assert.deepEqual(f.calls,[rpc('agy')]);
      release();
      await done;
      assert.deepEqual(f.calls,[rpc('agy'),['list',row?.id??'all',true]]);
    }
  });
  await t.test('pin polling and refreshing Codex do not call the quota plugin',async()=>{
    const f=fixture(patched);
    f.api.useUsageHostReports({serverId:'selected',shouldPoll:true});
    f.mount();
    await f.poll();
    await f.refresh(f.api.useReportRefresh('selected',codex));
    assert.deepEqual(f.calls,[['list','all',false],['list',codex.id,true]]);
  });
  await t.test('older host without sidebar RPC still lists and refreshes usage',async()=>{
    const f=fixture(patched);
    delete f.host.invokePluginRpc;
    const panel=f.api.useHostUsage('selected');
    f.mount();
    await f.poll();
    await f.refresh(panel);
    await f.refresh(f.api.useReportRefresh('selected',agy));
    assert.deepEqual(f.calls,[['list','all',false],['list','all',true],['list',agy.id,true]]);
  });
});
