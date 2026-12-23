'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {tmpdir} = require('node:os');
const {randomUUID} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {watch} = require('./idle.cjs');

function fixture(t) {
  let now = 0;
  const home = fs.mkdtempSync(path.join(tmpdir(),'paseo idle-'));
  const agentId = randomUUID(), threadId = randomUUID(), sub = randomUUID();
  const dir = path.join(home,'paseo-x','idle');
  const record = path.join(home,'agents','test',agentId+'.json');
  fs.mkdirSync(path.dirname(record),{recursive:true});
  const db = new DatabaseSync(path.join(home,'paseo.db'));
  db.exec('CREATE TABLE agent_message_queue_items(recipient_id TEXT)');
  t.after(()=>{db.close(); fs.rmSync(home,{recursive:true,force:true});});
  const agent = {id:agentId,lastStatus:'idle',provider:'codex',persistence:{sessionId:threadId}};
  const save = patch => fs.writeFileSync(record,JSON.stringify({...agent,...patch}));
  save({});
  const state = {threadId,revision:0,busy:false,released:0,child:{
    pid:4342,
    async call(method,p) {
      if (method==='thread/loaded/list') return p.cursor ? {data:[sub],nextCursor:null} : {data:[threadId],nextCursor:'page2'};
      if (method==='thread/read') return {thread:{id:p.threadId,status:{type:p.threadId===sub && state.active?'active':'idle'}}};
      assert.equal(method,'thread/backgroundTerminals/list');
      if (state.fail) throw Error('probe failed');
      if (state.race) state.revision++;
      return {data:p.threadId===sub && state.terminal ? [{}] : [],nextCursor:null};
    }
  }};
  const controller = watch({home,agentId,now:()=>now,snapshot:()=>state,
    park(child){assert.equal(child,state.child); state.released++; state.child=null;}});
  async function manual(pid=4342) {
    const file = path.join(dir,threadId+'.'+randomUUID().replaceAll('-',''));
    fs.writeFileSync(file+'.request',JSON.stringify({pid,threadId,agentId}));
    await controller.tick();
    fs.unlinkSync(file+'.request');
    if (fs.existsSync(file+'.response')) return JSON.parse(fs.readFileSync(file+'.response','utf8')).status;
  }
  return {state,save,db,agentId,threadId,dir,manual,controller,async tick(time=now){ now=time; await controller.tick(); }};
}

test('release after 60 seconds from the last turn, once only',async t=>{
  const {tick,controller,state} = fixture(t);
  await tick(59_999);
  controller.activity();
  await tick(119_998);
  assert.equal(state.released,0);
  await tick(119_999);
  await tick(200_000);
  assert.equal(state.released,1);
});

test('manual requests require the right process and no pending work on any page',async t=>{
  const {state,tick,manual} = fixture(t);
  await tick();
  assert.equal(await manual(124),undefined);
  for (const flag of ['busy','active','terminal','race','fail']) {
    state[flag]=true;
    assert.equal(await manual(),flag==='fail'?'unavailable':'busy');
    state[flag]=false;
  }
  assert.equal(state.released,0);
  assert.equal(await manual(),'released');
});

test('approval, child, queue, background and rebound sessions stay protected',async t=>{
  const {tick,save,manual,db,agentId,state} = fixture(t);
  await tick();
  for (const patch of [{lastStatus:'running'},{pendingPermissions:[{}]},{backgroundWork:{count:1}},
      {parentAgentId:randomUUID()},{activeTurn:{}},{waitingOn:{}},{localWaitingOn:1},{nextTurnPending:true},
      {persistence:{sessionId:randomUUID()}},{archivedAt:'today'}]) {
    save(patch);
    assert.equal(await manual(),'busy');
  }
  save({});
  db.prepare('INSERT INTO agent_message_queue_items VALUES (?)').run(agentId);
  await tick(60_000);
  assert.equal(await manual(),'busy');
  assert.equal(state.released,0);
  db.exec('DELETE FROM agent_message_queue_items');
  await tick(70_000);
  assert.equal(state.released,1);
});

test('expired or answered requests cannot trigger a release or block a later request',async t=>{
  const {state,tick,manual,dir,agentId,threadId,controller} = fixture(t);
  await tick();
  const expired = path.join(dir,threadId+'.'+'0'.repeat(32)+'.request');
  const answered = path.join(dir,threadId+'.'+'1'.repeat(32)+'.request');
  for (const file of [expired,answered]) fs.writeFileSync(file,JSON.stringify({pid:4342,agentId,threadId}));
  fs.utimesSync(expired,1,1);
  fs.writeFileSync(answered.replace('.request','.response'),'{"status":"busy"}');
  await tick(10_000);
  assert.equal(state.released,0);
  assert.equal(await manual(),'released');
  const marker = path.join(dir,threadId+'.json');
  assert.equal(JSON.parse(fs.readFileSync(marker,'utf8')).parked,true);
  controller.clear();
  assert.equal(fs.existsSync(marker),false);
});
