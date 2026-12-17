'use strict';
// Exercise the deployed bridge against a real Paseo store and synthetic Codex projection.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {pathToFileURL} = require('node:url');

async function test(root) {
  const server = process.versions.electron
    ? path.join(path.dirname(process.execPath), 'resources/app.asar/node_modules/@getpaseo/server')
    : path.join(process.env.LOCALAPPDATA, 'Programs/Paseo-CLI/node_modules/@getpaseo/server');
  const api = part => import(pathToFileURL(path.join(server, 'dist/server/server', part, 'index.js')).href);
  const {openDaemonDatabase} = await api('database');
  const {createStoredAgentTimeline, timelineSchema} = await api('agent/timeline');
  const {agentMessageQueueSchema} = await api('agent/agent-messages');
  const home = path.join(root, '.paseo'), codex = path.join(root, '.codex');
  fs.mkdirSync(home);
  fs.mkdirSync(codex);
  const agentId = 'fixture-agent', threadId = 'fixture-thread', scope = {agentId};
  const file = path.join(home, 'agent.json');
  fs.writeFileSync(file, JSON.stringify({id:agentId, provider:'codex', cwd:root,
    persistence:{sessionId:threadId}, lastStatus:'closed'}));
  const native = new DatabaseSync(path.join(codex, 'thread_history_1.sqlite'));
  try {
    native.exec('CREATE TABLE thread_items(thread_id TEXT, rollout_ordinal INTEGER, item_json TEXT, created_at_ms INTEGER)');
    const insert = native.prepare('INSERT INTO thread_items VALUES(?,?,?,?)');
    [
      {type:'userMessage', id:'u1', content:[{type:'text', text:'first'}]},
      {type:'agentMessage', id:'a1', text:'old answer', phase:'final_answer'},
      {type:'userMessage', id:'u2', content:[{type:'text', text:'next'}]},
      {type:'agentMessage', id:'a2', text:'new answer', phase:'final_answer'},
    ].forEach((item,i) => insert.run(threadId, i, JSON.stringify(item), 1700000000000+i));
  } finally { native.close(); }

  const store = openDaemonDatabase({path:path.join(home,'paseo.db'),
    modules:[timelineSchema,agentMessageQueueSchema],logger:console});
  const timeline = createStoredAgentTimeline(store);
  function replay() {
    const stdout = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning',
      path.join(__dirname, 'codex-history.cjs'), server, file, agentId, threadId, '2', home], {
      cwd:root, windowsHide:true, encoding:'utf8',
      env:{...process.env, HOME:root, USERPROFILE:root, PASEO_HOME:home, CODEX_HOME:codex},
    });
    return JSON.parse(stdout);
  }
  try {
    await timeline.create(scope,{entries:[
      {item:{type:'user_message', text:'first', messageId:'m0', clientMessageId:'c0'}, rejected:true},
      {item:{type:'user_message', text:'first', messageId:'m1', clientMessageId:'c1'}, providerMessageId:'u1'},
      {item:{type:'assistant_message', text:'old answer', messageId:'a1'}},
    ]});
    const before = await timeline.readRows(scope);
    assert.equal(before[0].rejected,true);
    assert.equal(before[0].providerMessageId,undefined);
    assert.equal(before[1].providerMessageId,'u1');
    assert.deepEqual(replay(),{state:'appended',count:2,users:2});
    const after = await timeline.readRows(scope);
    assert.deepEqual(after.slice(0,3),before);
    assert.deepEqual(after.slice(3).map(({item})=>[item.type,item.text]),
      [['user_message','next'],['assistant_message','new answer']]);
    assert.deepEqual(replay(),{state:'unchanged',count:2,users:2});
    assert.deepEqual(await timeline.readRows(scope),after);
    console.log('Bound Codex replay OK: rejection and retry preserved, one full turn appended, repeat unchanged');
  } finally {
    await timeline.close();
    store.close();
  }
}

const tmp = fs.realpathSync(os.tmpdir());
const root = fs.realpathSync(fs.mkdtempSync(path.join(tmp,'paseo-bound-replay-')));
assert.equal(path.dirname(root), tmp);
assert.match(path.basename(root), /^paseo-bound-replay-/);
test(root).finally(() => fs.rmSync(root,{recursive:true,force:true}))
  .catch(error => {console.error(error); process.exitCode=1;});
