const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync,existsSync} = require('node:fs');
const {join} = require('node:path');
const {createHash} = require('node:crypto');
const {runInNewContext} = require('node:vm');
const {name,original} = require('./desktop-paste.cjs');
const {transform} = require('./desktop-history.cjs');

// Use the pinned renderer or its supported paste overlay. Never run a whole desktop bundle.
function sourceBundle() {
  const file = process.env.PASEO_X_TEST_RENDERER;
  const local = process.env.LOCALAPPDATA;
  const files = file ? [file] : local ? [
    ...['Paseo-Desktop-0.22.1','Paseo'].map(dir =>
      join(local,'Programs',dir,'resources','app-dist','_expo','static','js','web',name)),
    join(local,'PaseoSetup','Paseo-X','history-0221-backup',name),
  ] : [];
  for (const path of files) {
    if (!file && !existsSync(path)) continue;
    const source = readFileSync(path,'utf8');
    const sha = createHash('sha256').update(source).digest('hex');
    if ([original,'5c28760cc86fd297a181cb493615edf06e494c84c37027fe8fd54a4e56e29efb'].includes(sha)) return source;
    if (file) assert.fail('Expected the 0.22.1 Windows renderer or paste overlay');
  }
}

// Run the real Metro timeline owner, forward-page planner and page size with fixture I/O.
function loadOwner(source) {
  const patched = transform(source).toString();
  const modules = new Map();
  for (const id of [2843,2842,2841]) {
    const marker = patched.indexOf('},'+id+',[');
    assert.ok(marker >= 0, 'missing renderer module '+id);
    const start = patched.lastIndexOf('__d(',marker);
    const end = patched.indexOf('\n',marker);
    runInNewContext(patched.slice(start,end),{
      setTimeout,clearTimeout,
      __d(factory,key,deps) {
        assert.equal(key,id);
        const exports = {};
        factory(null,n => modules.get(n),null,null,null,exports,deps);
        modules.set(key,exports);
      },
    });
  }
  // Exercise the exact effect pasted in SessionContext, including its client and owner bindings.
  const start = patched.indexOf('()=>{F.current?.setConnected(S)');
  const end = patched.indexOf('},[S,c,s,w,E,l])',start);
  assert.ok(start>=0 && end>start);
  const connect = runInNewContext('(c,F,S)=>('+patched.slice(start,end+1)+')()');
  return {create:modules.get(2841).createViewedTimelineSync,connect};
}

const tick = () => new Promise(resolve => setImmediate(resolve));

async function host(t,{create,connect}) {
  const reads = [], errors = [];
  let seq = 1040, head = 1040, update, releases = 0, wait;
  const owner = create({
    prepare:async()=>{}, isArchived:()=>false, replaceDemandedAgentIds(){},
    onCatchUpOwed(){}, onCatchUpSettled(){}, onCatchUpEnded(){},
    canCheckFreshness:()=>true, applyCurrentTimeline(){},
    observe:ids=>({
      ready:Promise.resolve({timelines:Object.fromEntries(ids.map(id=>[id,'current']))}),
      release:async()=>{},
    }),
    readCursor:()=>({epoch:'a',endSeq:seq}),
    async fetchPage(id,page) {
      assert.equal(page.direction,'after');
      assert.equal(page.projection,'projected');
      assert.equal(page.cursor.epoch,'a');
      assert.equal(page.cursor.seq,seq);
      const end = head;
      reads.push([id,page.cursor.seq,end]);
      await wait;
      seq=end;
      return {outcome:'applied',hasNewer:false,endCursor:{epoch:'a',seq}};
    },
    reportError:error=>errors.push(error),
  });
  const stop = connect({
    getLastServerInfoMessage:()=>({features:{pluginSubscriptions:true}}),
    observePluginRpc(plugin,rpc) {
      assert.equal(plugin,'paseo-agent-sidebar');
      assert.equal(rpc,'sidebar.history');
      return {
        ready:Promise.resolve(), subscribe(observer){update=observer.update;},
        async release(){releases++;},
      };
    },
  },{current:owner},true);
  t.after(()=>{
    if(!releases) stop();
    owner.dispose();
    assert.equal(releases,1);
    assert.deepEqual(errors,[]);
  });
  owner.replaceVisibleAgentIds('pane',['chat']);
  await tick();
  assert.equal(owner.getAgentTimelineStatus('chat'),'ready');
  assert.deepEqual(reads,[]);
  return {
    owner,reads,stop,
    delay(){
      const {promise,resolve}=Promise.withResolvers();
      wait=promise;
      return resolve;
    },
    emit(next,manual=1) {
      head=next;
      const row={epoch:'a',seq:head,lastUserMessageAt:'2026-01-02T00:01:00Z',lastActivityAt:'2026-01-02T00:02:00Z'};
      const activity={chat:row,neverOpened:row};
      update({type:'plugin.rpc.event',payload:{event:{activity,manual}}});
    },
  };
}

const source=sourceBundle();
test('Windows timeline overlay', {skip: !source && 'Set PASEO_X_TEST_RENDERER to the 0.22.1 Windows JS bundle'}, async t=>{
  const api=loadOwner(source);
  await t.test('only the host with new history catches up, manual sync also checks an unchanged head',async t=>{
    const a=await host(t,api), b=await host(t,api);
    a.emit(1040);
    b.emit(1040);
    await tick();
    assert.deepEqual(a.reads,[]);
    a.emit(1074);
    await tick();
    a.emit(1074);
    await tick();
    assert.deepEqual(a.reads,[['chat',1040,1074]]);
    a.emit(1074,2);
    await tick();
    a.emit(1074,2);
    await tick();
    assert.deepEqual(a.reads,[['chat',1040,1074],['chat',1074,1074]]);
    assert.deepEqual(b.reads,[]);
  });
  await t.test('an opened but hidden chat catches up; closed tabs and disposed feeds stay quiet',async t=>{
    const a=await host(t,api);
    a.owner.replaceVisibleAgentIds('pane',[]);
    a.emit(1050);
    await tick();
    assert.deepEqual(a.reads,[['chat',1040,1050]]);
    a.owner.replaceOpenTabAgentIds([]);
    a.emit(1051,2);
    await tick();
    assert.equal(a.reads.length,1);
    a.owner.replaceVisibleAgentIds('pane',['chat']);
    await tick();
    a.stop();
    a.emit(1052);
    await tick();
    assert.equal(a.reads.length,1);
  });
  await t.test('events during an in-flight page coalesce and resume from the applied cursor',async t=>{
    const a=await host(t,api);
    const release=a.delay();
    a.emit(1051);
    a.emit(1060);
    a.emit(1074);
    await tick();
    assert.deepEqual(a.reads,[['chat',1040,1051]]);
    release();
    await tick();
    assert.deepEqual(a.reads,[['chat',1040,1051],['chat',1051,1074]]);
    assert.equal(a.owner.getAgentTimelineStatus('chat'),'ready');
  });
});
