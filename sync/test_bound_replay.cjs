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
  const agent = {id:agentId, provider:'codex', cwd:root,
    persistence:{sessionId:threadId}, lastStatus:'closed'};
  const save = changes => fs.writeFileSync(file, JSON.stringify({...agent,...changes}));
  save();
  const native = new DatabaseSync(path.join(codex, 'thread_history_1.sqlite'));
  native.exec(`CREATE TABLE thread_items(thread_id,turn_id,item_id,rollout_ordinal,item_json,created_at_ms);
               CREATE TABLE thread_turns(thread_id,turn_id,status,final_agent_item_id,rollout_ordinal)`);
  const insert = native.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?,?)');
  let ordinal=0;
  function turn(n,question,answer) {
    const id='t'+n;
    native.prepare('INSERT INTO thread_turns VALUES(?,?,?,?,?)').run(threadId,id,'completed','a'+n,ordinal);
    const items=[
      {type:'userMessage',id:'u'+n,content:[{type:'text',text:question}]},
      {type:'agentMessage',id:'a'+n,text:answer},
    ];
    for (const item of items) insert.run(threadId,id,item.id,++ordinal,JSON.stringify(item),1700000000000+ordinal);
  }
  turn(1,'first','old answer');
  turn(2,'next','new answer');

  const store = openDaemonDatabase({path:path.join(home,'paseo.db'),
    modules:[timelineSchema,agentMessageQueueSchema],logger:console});
  const timeline = createStoredAgentTimeline(store);
  let expected=2;
  function replay(...owner) {
    const stdout = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning',
      path.join(__dirname, 'codex-history.cjs'), server, file, agentId, threadId, String(expected), home, ...owner], {
      cwd:root, windowsHide:true, encoding:'utf8',
      env:{...process.env, HOME:root, USERPROFILE:root, PASEO_HOME:home, CODEX_HOME:codex},
    });
    return JSON.parse(stdout);
  }
  try {
    const seed = {entries:[
      {item:{type:'user_message', text:'first', messageId:'m0', clientMessageId:'c0'}, rejected:true},
      {item:{type:'user_message', text:'first', messageId:'m1', clientMessageId:'c1'}, providerMessageId:'u1'},
      {item:{type:'assistant_message', text:'old answer', messageId:'a1'}},
    ]};
    await timeline.create(scope,seed);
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

    await timeline.create(scope,seed);
    const parked = () => replay(String(process.pid));
    const changed = {state:'changed'};
    const marker = path.join(home,'paseo-x','idle',threadId+'.json');
    const park = changes => fs.writeFileSync(marker, JSON.stringify({pid:0, parked:true,
      wrapperPid:process.pid, agentId, threadId, ...changes}));
    fs.mkdirSync(path.dirname(marker),{recursive:true});
    const updatedAt='2026-12-23T09:59:24.880Z';
    save({lastStatus:'idle',updatedAt});
    const stored=()=>replay('stored:'+updatedAt);
    const lock=path.join(codex,'thread-writer-locks',threadId+'.lock');
    fs.mkdirSync(path.dirname(lock));
    fs.writeFileSync(lock,'');
    assert.deepEqual(stored(),changed);
    fs.unlinkSync(lock);
    assert.deepEqual(replay('stored:earlier'),changed);
    assert.equal(stored().state,'appended');
    assert.equal(stored().state,'unchanged');
    await timeline.create(scope,seed);
    const staleSeed = await timeline.readRows(scope);
    const exited = Number(execFileSync(process.execPath,['-p','process.pid'],{windowsHide:true}));
    const stale = () => replay(String(exited),updatedAt);
    park({wrapperPid:exited,busy:false});
    fs.writeFileSync(lock,'');
    assert.deepEqual(stale(),changed);
    fs.unlinkSync(lock);
    assert.deepEqual(replay(String(exited),'earlier'),changed);
    save({lastStatus:'idle',updatedAt,resumeOnStartup:true});
    assert.deepEqual(stale(),changed);
    save({lastStatus:'idle',updatedAt});
    park({wrapperPid:exited,busy:true});
    assert.deepEqual(stale(),changed);
    park({wrapperPid:exited,busy:false});
    assert.deepEqual(await timeline.readRows(scope),staleSeed);
    assert.equal(stale().state,'appended');
    assert.equal(stale().state,'unchanged');
    assert.deepEqual((await timeline.readRows(scope)).map(r=>r.item.text),after.map(r=>r.item.text));
    console.log('Exited parked launcher: idle snapshot, lock and retry checks OK');
    await timeline.create(scope,seed);
    const original = await timeline.readRows(scope);
    fs.unlinkSync(marker);
    save({lastStatus:'idle'});
    assert.deepEqual(replay(), changed);
    assert.deepEqual(parked(), changed);
    park({wrapperPid:process.pid+1});
    assert.deepEqual(parked(), changed);
    park();
    save({lastStatus:'running'});
    assert.deepEqual(parked(), changed);
    save({lastStatus:'idle', id:'other'});
    assert.deepEqual(parked(), changed);
    save({lastStatus:'idle', previousSessions:[{provider:'codex',sessionId:threadId}]});
    assert.deepEqual(parked(), changed);
    save({lastStatus:'idle'});
    // Exercise the final guard deterministically after the timeline insert.
    const db = new DatabaseSync(path.join(home,'paseo.db'));
    try {
      db.exec(`CREATE TRIGGER enqueue AFTER INSERT ON timeline_rows
        WHEN NEW.item_type='user_message' BEGIN
        INSERT INTO agent_message_queue_recipients VALUES('fixture-agent',2);
        INSERT INTO agent_message_queue_items
          (recipient_id,id_json,seq,enqueued_at,text_json,attachments_json,unarchive,clear_pending_permissions,held,state)
          VALUES('fixture-agent','"queued"',1,'now','"next"','[]',0,0,0,'queued');
        END`);
      assert.deepEqual(parked(),changed);
      assert.equal(db.prepare('SELECT count(*) n FROM agent_message_queue_items').get().n,0);
      assert.deepEqual(await timeline.readRows(scope),original);
      db.exec('DROP TRIGGER enqueue');
    } finally { db.close(); }
    assert.deepEqual(parked(),{state:'appended',count:2,users:2});
    assert.deepEqual(parked(),{state:'unchanged',count:2,users:2});
    assert.deepEqual((await timeline.readRows(scope)).map(r=>r.item.text),after.map(r=>r.item.text));
    console.log('Parked Codex replay OK: owner and agent changes rejected, late queue rolled back, retry idempotent');

    save();
    const next={item:{type:'user_message',text:'next',messageId:'u2'}};
    const assistant=(messageId,text)=>({item:{type:'assistant_message',text,messageId}});
    const first=seed.entries.slice(0,2);
    const partial=[...first,assistant('a1','\n\n---\n\nold answer'),next];
    const reset=entries=>timeline.create(scope,{entries});
    const unchanged=async(state='diverged')=>{
      const rows=await timeline.readRows(scope);
      assert.equal(replay().state,state);
      assert.deepEqual(await timeline.readRows(scope),rows);
    };
    await reset(partial);
    assert.equal(replay().state,'appended');
    assert.equal((await timeline.readRows(scope)).at(-1).item.text,'new answer');
    await unchanged('unchanged');
    await reset([...partial,assistant('a2','different answer')]);
    await unchanged();
    await reset([...partial,assistant('other','new answer')]);
    await unchanged();
    await reset([...partial.slice(0,-1),{item:{...next.item,text:'other'}}]);
    await unchanged();
    await reset([...first,next]);
    await unchanged();
    await reset([...partial,{item:{type:'user_message',text:'failed'},rejected:true}]);
    await unchanged();
    console.log('Final answer replay OK: divider supported, conflicts, middle gaps and rejected tail blocked');

    // Gaps in the source sequence prevent Paseo from folding a stream into a single visible row.
    const split=parts=>timeline.create(scope,{rows:[...first,...parts].map((row,i)=>({
      seq:2*i+1,timestamp:'2026-12-23T10:00:00.000Z',...row,
    }))});
    const fragment=text=>({...assistant('a1',text),turnId:'t1',provider:'codex'});
    const answer1=text=>native.prepare('UPDATE thread_items SET item_json=? WHERE item_id=?').run(
      JSON.stringify({id:'a1',type:'agentMessage',text}),'a1');
    const left='甲'.repeat(470), right='乙'.repeat(186);
    answer1(left+right);
    await split([fragment(left),fragment(right.slice(0,80))]);
    await timeline.append(scope,[fragment(right.slice(80))]);
    const originalSplit=await timeline.readRows(scope);
    assert.deepEqual(originalSplit.slice(-2).map(r=>r.item.text),[left,right]);
    assert.deepEqual(replay(),{state:'appended',count:2,users:2});
    const filled=await timeline.readRows(scope);
    assert.deepEqual(filled.slice(0,originalSplit.length),originalSplit);
    assert.deepEqual(filled.slice(originalSplit.length).map(r=>r.item.messageId),['u2','a2']);
    await unchanged('unchanged');

    answer1('old answer');
    await split([assistant('a1','\n\n---\n\nold'),assistant('a1',' '),assistant('a1','answer'),next]);
    assert.equal(replay().state,'appended');
    await unchanged('unchanged');
    const start=fragment('old '), end=fragment('answer');
    for (const parts of [
      [start],[end,start],[start,start,end],[start,fragment('edited')],
      [start,{...end,turnId:'t2'}],[start,{...end,provider:'claude'}],
      [start,{item:{type:'reasoning',text:'interrupted'}},end],
      [start,assistant('else','answer')],[start,next,end],
      [fragment('old answer'),next,fragment('old answer'),assistant('a2','new answer')],
    ]) {
      await split(parts);
      await unchanged();
    }
    console.log('Split finals OK: exact adjacent fragments replay once, malformed streams stay untouched');

    const previous={provider:'claude',sessionId:'old'};
    save({previousSessions:[previous]});
    await reset([{provider:'claude',item:{type:'user_message',text:'earlier',messageId:'other'}}]);
    await unchanged('changed');
    const context={includedItems:1,truncated:false,charCount:1,budgetChars:200};
    const intent=await timeline.beginProviderSwitch(scope,{
      messageId:'switch',fromProvider:'claude',fromPersistence:previous,toProvider:'codex',
      toConfig:{},targetPersistence:null,context,
    });
    await timeline.commitProviderSwitch(scope,intent.id,{markerEntry:{provider:'codex',item:{
      type:'provider_switch',fromProvider:'claude',toProvider:'codex',
      fromSessionId:previous.sessionId,toSessionId:null,context,
    }}});
    await unchanged('changed');
    await timeline.completeProviderSwitch(scope,intent.id);
    await timeline.append(scope,[{provider:'codex',providerPromptText:'first',providerMessageId:'u1',
      item:{type:'user_message',messageId:'sent',clientMessageId:'sent',text:'shown'}}]);
    const old=await timeline.readRows(scope);
    assert.equal(replay().state,'appended');
    assert.deepEqual((await timeline.readRows(scope)).slice(0,old.length),old);
    await unchanged('unchanged');
    save();
    console.log('Provider switch replay OK: boundary required, open switch blocked, rendered prompt matched');

    insert.run(threadId,'t2','early',2.5,JSON.stringify({
      type:'agentMessage',id:'early',text:'progress',phase:'commentary',
    }),1700000000002);
    await reset([...partial.slice(0,-1),assistant('early','progress'),next]);
    assert.equal(replay().state,'appended');
    await unchanged('unchanged');
    await reset([...partial.slice(0,-1),assistant('unknown','progress'),next]);
    await unchanged();

    insert.run(threadId,'t2','c2',3.5,JSON.stringify({
      type:'agentMessage',id:'c2',text:'new answer',phase:'commentary',
    }),1700000000003);
    turn(3,'third','three');
    turn(4,'fourth','four');
    expected=4;
    const prefix=[...partial,assistant('c2','new answer')];
    await reset(prefix);
    assert.equal(replay().state,'appended');
    assert.deepEqual((await timeline.readRows(scope)).slice(prefix.length).map(r=>r.item.messageId),
      ['a2','u3','a3','u4','a4']);
    await unchanged('unchanged');
    await reset([...partial,assistant('a2','other')]);
    await unchanged();
    // Desktop resumed an interrupted turn without another user prompt. Paseo stopped at the tool.
    const {threadItemToTimeline}=await import(pathToFileURL(
      path.join(server,'dist/server/server/agent/providers/codex-app-server-agent.js')).href);
    const image={type:'imageView',id:'picture',path:path.join(root,'画面 1.png')};
    const tool={type:'commandExecution',id:'last-tool',command:'echo ready',status:'completed'};
    const generated={type:'imageGeneration',id:'created',savedPath:path.join(root,'result.png')};
    const mapped=async item=>({provider:'codex',item:await threadItemToTimeline(item)});
    const preview=await mapped(image), boundary=await mapped(tool);
    const interrupted=[...prefix,preview,boundary];
    native.exec("UPDATE thread_turns SET status='interrupted',final_agent_item_id=NULL WHERE turn_id='t2';"+
      "INSERT INTO thread_turns VALUES('fixture-thread','resume','completed','a2',3.8);"+
      "UPDATE thread_items SET turn_id='resume' WHERE item_id='a2'");
    for (const [tid,n,item] of [['t2',3.6,image],['t2',3.7,tool],['resume',3.9,generated]]) {
      insert.run(threadId,tid,item.id,n,JSON.stringify(item),1700000000003);
    }
    await reset(interrupted);
    const existing=await timeline.readRows(scope);
    assert.equal(replay().state,'appended');
    const resumed=await timeline.readRows(scope);
    assert.deepEqual(resumed.slice(0,existing.length),existing);
    assert.deepEqual(resumed.slice(existing.length).map(r=>r.item.messageId),
      ['tool-image:created:0','a2','u3','a3','u4','a4']);
    await unchanged('unchanged');
    for (const item of [{...preview.item,text:'not the same image'},{...preview.item,messageId:'tool-image:other:0'}]) {
      await reset([...prefix,{item},boundary]);
      await unchanged();
    }
    await reset([...interrupted,await mapped(generated)]);
    assert.equal(replay().state,'appended');
    assert.equal((await timeline.readRows(scope)).filter(r=>r.item.messageId==='tool-image:created:0').length,1);
    await unchanged('unchanged');
    console.log('Image replay OK: preview verified, interrupted continuation restored once, mismatches blocked');
    await reset(prefix);
    save({archivedAt:'2026-12-23T00:00:00Z'});
    await unchanged('changed');
    save();
    native.exec("UPDATE thread_turns SET status='inProgress' WHERE turn_id='t4'");
    await unchanged('changed');
    native.exec("UPDATE thread_turns SET status='completed' WHERE turn_id='t4'");
    native.prepare('UPDATE thread_items SET item_json=? WHERE item_id=?').run(
      JSON.stringify({id:'a4',type:'agentMessage',text:'x'.repeat(300000)}),'a4');
    await unchanged();
    console.log('Multi-turn replay OK: missing final and two turns, commentary, archive guard, truncation rollback');
  } finally {
    native.close();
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
