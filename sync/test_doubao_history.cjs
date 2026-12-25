'use strict';
// Use Paseo's real timeline code against a disposable database, without a provider.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {pathToFileURL}=require('node:url');

async function test(home) {
  const server=process.versions.electron
    ? path.join(path.dirname(process.execPath),'resources/app.asar/node_modules/@getpaseo/server')
    : path.join(process.env.LOCALAPPDATA,'Programs/Paseo-CLI/node_modules/@getpaseo/server');
  const api=part=>import(pathToFileURL(path.join(server,'dist/server/server',part,'index.js')).href);
  const {openDaemonDatabase}=await api('database');
  const {createStoredAgentTimeline,timelineSchema}=await api('agent/timeline');
  const {agentMessageQueueSchema}=await api('agent/agent-messages');
  const agentId='fixture-agent', scope={agentId}, file=path.join(home,'agent.json');
  const updatedAt='2026-12-24T00:00:00Z';
  let sid='12345678901234567';
  const save=changes=>fs.writeFileSync(file,JSON.stringify({
    id:agentId,provider:'doubao',persistence:{provider:'doubao',sessionId:sid},updatedAt,lastStatus:'idle',...changes,
  }));
  const turns=[{query:'第一轮',response:'答复一'},{query:'第二轮',response:'答复二'}];
  function replay(input=turns) {
    const stdout=execFileSync(process.execPath,['--disable-warning=ExperimentalWarning',
      path.join(__dirname,'doubao-history.cjs'),server,file,agentId,sid,home,updatedAt],{
      cwd:home,windowsHide:true,encoding:'utf8',input:JSON.stringify(input),
      env:{...process.env,HOME:home,USERPROFILE:home,PASEO_HOME:home},
    });
    return JSON.parse(stdout).state;
  }
  const store=openDaemonDatabase({path:path.join(home,'paseo.db'),
    modules:[timelineSchema,agentMessageQueueSchema],logger:console});
  const timeline=createStoredAgentTimeline(store);
  const reset=entries=>timeline.create(scope,{entries});
  const read=()=>timeline.readRows(scope);
  const unchanged=async(state,input)=>{
    const before=await read();
    assert.equal(replay(input),state);
    assert.deepEqual(await read(),before);
  };
  const question={provider:'doubao',item:{type:'user_message',messageId:'m0',text:'第一轮'}};
  const answer={provider:'doubao',item:{type:'assistant_message',messageId:'a0',text:'答复一'}};
  const next={provider:'doubao',item:{type:'user_message',messageId:'m1',text:'第二轮'}};
  try {
    save({lastStatus:'closed'});
    await reset([question]);
    assert.equal(replay(),'appended');
    const first=await read();
    assert.deepEqual(first.map(r=>r.item.messageId),['m0','doubao:'+sid+':0','native:'+sid+':1','doubao:'+sid+':1']);
    assert.deepEqual(first.map(r=>r.item.text),['第一轮','答复一','第二轮','答复二']);
    await unchanged('unchanged');
    await unchanged('diverged',turns.slice(0,1));
    await unchanged('diverged',[{...turns[0],response:'冲突'},turns[1]]);
    await reset([question,next]);
    await unchanged('diverged');
    await reset([question,answer]);
    await unchanged('diverged',[{...turns[0],query:'首问已修改'},turns[1]]);
    await unchanged('diverged',[turns[0],{...turns[1],response:'x'.repeat(300000)}]);
    assert.equal(replay([{...turns[0],response:'答复一完成'},turns[1]]),'appended');
    assert.equal((await read())[1].item.messageId,'a0');
    await reset([question,answer]);
    const partial=[turns[0],{...turns[1],response:''}];
    assert.equal(replay(partial),'appended');
    assert.equal((await read()).length,3);
    await unchanged('unchanged',partial);
    assert.equal(replay(),'appended');
    assert.equal((await read()).length,4);
    console.log('Doubao numeric history: tail reply, full turns, conflicts, truncation and empty replies OK');

    sid='00000000-0000-4000-9000-0123456789ab';
    save({labels:{'paseo.parent-agent-id':'source'}});
    const parent={provider:'doubao',providerPromptText:'第一轮',
      item:{type:'tool_call',callId:'agent-call',name:'agent_message',status:'completed',detail:{type:'unknown'}}};
    const submitted={...next,providerPromptText:' 第二轮 ',providerMessageId:'server-id',
      item:{...next.item,text:'本地显示',clientMessageId:'client-id'}};
    await reset([parent,{item:{type:'assistant_message',messageId:'a0',text:'处理中'}},
      {item:{type:'assistant_message',messageId:'a1',text:'\n\n---\n\n答复一'}},submitted]);
    const before=await read();
    const native=[turns[0],{...turns[1],answerId:'original-answer'},
      {query:'第三轮',response:'答复三',userId:'original-question-3',answerId:'original-answer-3'}];
    assert.equal(replay(native),'appended');
    assert.deepEqual((await read()).slice(0,before.length),before);
    assert.deepEqual((await read()).slice(before.length).map(r=>r.item.messageId),
      ['original-answer','original-question-3','original-answer-3']);
    await unchanged('unchanged',native);
    console.log('Doubao ACP history: parent message, provider text and final assistant message OK');

    const prefix='答'.repeat(37)+'\n';
    const suffix='续'.repeat(741);
    const fragment=text=>({provider:'doubao',turnId:'turn-2',
      item:{type:'assistant_message',messageId:'answer-2',text}});
    const completed=[turns[0],{...turns[1],response:prefix+suffix,answerId:'answer-2'},
      {query:'第三轮',response:'答复三'},{query:'第四轮',response:'答复四'}];
    await reset([question,answer,next,fragment(prefix.slice(0,20))]);
    await timeline.append(scope,[fragment(prefix.slice(20))]);
    const short=await read();
    assert.equal(short.length,4);
    await unchanged('diverged',[{...turns[0],response:'答复一改写'},...completed.slice(1)]);
    await unchanged('diverged',[turns[0],{...completed[1],response:prefix.trim()+suffix}]);
    await unchanged('diverged',[turns[0],{...completed[1],answerId:'other'}]);
    await unchanged('diverged',[turns[0],{...completed[1],response:prefix+'x'.repeat(300000)}]);
    await unchanged('diverged',[...completed,{query:'第五轮',response:'x'.repeat(300000)}]);
    assert.equal(replay(completed),'appended');
    const extended=await read();
    assert.equal(extended.length,8);
    assert.deepEqual(extended.slice(0,3),short.slice(0,3));
    assert.equal(extended[3].seqStart,short[3].seqStart);
    assert.equal(extended[3].turnId,short[3].turnId);
    assert.equal(extended[3].item.messageId,short[3].item.messageId);
    assert.equal(extended[3].item.text,prefix+suffix);
    const audit=new DatabaseSync(path.join(home,'paseo.db'),{readOnly:true});
    try {
      const chunks=audit.prepare('SELECT text_json FROM timeline_text WHERE seq_start=? ORDER BY seq')
        .all(short[3].seqStart).map(r=>JSON.parse(r.text_json));
      assert.deepEqual(chunks,[prefix.slice(0,20),prefix.slice(20),suffix]);
    } finally {audit.close();}
    assert.deepEqual(extended.slice(4).map(r=>r.item.text),['第三轮','答复三','第四轮','答复四']);
    await unchanged('unchanged',completed);
    await reset([question,answer,next,fragment(prefix),{item:{type:'reasoning',text:'后续事件'}}]);
    await unchanged('diverged',completed);
    await reset([question,answer,next,fragment(prefix)]);
    assert.equal(replay(completed.slice(0,2)),'appended');
    await unchanged('unchanged',completed.slice(0,2));
    console.log('Doubao tail: stable ID, suffix only, no overwrite, atomic following turns OK');

    await reset([question,answer]);
    for (const changes of [
      {lastStatus:'running'}, {archivedAt:updatedAt}, {waitingOn:'approval'}, {nextTurnPending:true},
      {activeTurn:{id:'turn'}}, {backgroundWork:{count:1}}, {updatedAt:'later'}, {provider:'codex'},
      {persistence:{sessionId:'other'}}, {previousSessions:[{provider:'codex',sessionId:'prior'}]},
    ]) {
      save(changes);
      await unchanged('changed');
    }
    save();
    await reset([question,answer,{...submitted,providerMessageId:undefined}]);
    await unchanged('changed');
    await reset([question,answer]);
    const db=new DatabaseSync(path.join(home,'paseo.db'));
    try {
      const enqueue=`CREATE TRIGGER enqueue AFTER INSERT ON timeline_rows
        WHEN NEW.item_type='user_message' AND NOT EXISTS (SELECT 1 FROM agent_message_queue_items) BEGIN
          INSERT INTO agent_message_queue_recipients VALUES('fixture-agent',2);
          INSERT INTO agent_message_queue_items
            (recipient_id,id_json,seq,enqueued_at,text_json,attachments_json,unarchive,clear_pending_permissions,held,state)
            VALUES('fixture-agent','"q"',1,'now','"queued"','[]',0,0,0,'queued');
        END`;
      db.exec(enqueue);
      await unchanged('changed');
      assert.equal(db.prepare('SELECT count(*) n FROM agent_message_queue_items').get().n,0);
      db.exec('DROP TRIGGER enqueue');
      await reset([question,answer,next,fragment(prefix)]);
      db.exec(enqueue);
      await unchanged('changed',completed);
      assert.equal(db.prepare('SELECT count(*) n FROM agent_message_queue_items').get().n,0);
      db.exec('DROP TRIGGER enqueue');
    } finally {db.close();}
    await reset([question,answer]);
    assert.equal(replay(),'appended');
    await unchanged('unchanged');
    console.log('Doubao concurrency: busy, switched, archived, stale, queued and unacknowledged writes blocked');

    sid='dbw-0123456789abcdef-12345678901234567';
    save({lastStatus:'closed'});
    const missing='〔豆包未提供提问文本〕';
    const placeholder=()=>({provider:'doubao',item:{type:'user_message',messageId:'native:'+sid+':1',text:missing}});
    const adjacent=()=>({provider:'doubao',item:{type:'assistant_message',messageId:'doubao:'+sid+':1',text:'答复二'}});
    const recovered=[turns[0],{...turns[1],query:'原定任务 "计划"\n第二行',recovered:true}];
    const imported=async(q=placeholder(),a=adjacent(),...rest)=>reset([question,answer,q,a,...rest]);
    await imported();
    const original=await read();
    await unchanged('diverged',turns);
    await unchanged('diverged',[turns[0],{...recovered[1],recovered:'true'}]);
    await unchanged('diverged',[turns[0],{...recovered[1],response:'答复二 '}]);
    await unchanged('diverged',[turns[0],{...recovered[1],response:'答复二继续'}]);
    await unchanged('diverged',[turns[0],{...recovered[1],response:''}]);
    await unchanged('diverged',[{...turns[0],query:'前文冲突'},recovered[1]]);
    await unchanged('diverged',[...recovered,{query:'之后',response:'x'.repeat(300000)}]);
    assert.equal(replay(recovered),'appended');
    original[2].item.text=recovered[1].query;
    assert.deepEqual(await read(),original);
    await unchanged('unchanged',recovered);
    await unchanged('diverged',[turns[0],{...recovered[1],query:'改写旧任务'}]);
    for (const q of [
      {...placeholder(),provider:undefined},{...placeholder(),providerPromptText:missing},
      {...placeholder(),item:{...placeholder().item,messageId:'native:'+sid+':0'}},
      {...placeholder(),item:{...placeholder().item,text:' '+missing}},
      {...placeholder(),item:{...placeholder().item,text:'已有原文'}},
    ]) {
      await imported(q);
      await unchanged('diverged',recovered);
    }
    for (const a of [
      {...adjacent(),provider:undefined},{...adjacent(),item:{...adjacent().item,messageId:'other'}},
      {...adjacent(),item:{...adjacent().item,text:'不同回答'}},
    ]) {
      await imported(placeholder(),a);
      await unchanged('diverged',recovered);
    }
    await imported(placeholder(),{item:{type:'reasoning',text:'中间有事件'}},adjacent());
    await unchanged('diverged',recovered);
    await imported(placeholder(),adjacent(),{...adjacent(),item:{...adjacent().item,messageId:'extra'}});
    await unchanged('diverged',recovered);
    await imported(placeholder(),adjacent(),next);
    await unchanged('diverged',[...recovered,{query:'后文冲突',response:'第三轮'}]);
    await imported();
    const check=new DatabaseSync(path.join(home,'paseo.db'));
    try {
      check.exec(`CREATE TRIGGER veto AFTER UPDATE OF row ON timeline_rows
        WHEN NEW.item_type='user_message' BEGIN
          UPDATE timeline_rows SET row=OLD.row WHERE scope_id=NEW.scope_id AND seq_start=NEW.seq_start;
        END`);
      await unchanged('diverged',recovered);
      check.exec('DROP TRIGGER veto');
    } finally {check.close();}
    const future=[...recovered,{query:'第三轮',response:'答复三'}];
    assert.equal(replay(future),'appended');
    assert.deepEqual((await read()).map(r=>r.item.text),['第一轮','答复一',recovered[1].query,'答复二','第三轮','答复三']);
    await unchanged('unchanged',future);
    sid='00000000-0000-4000-9000-0123456789ab';
    save();
    await imported();
    await unchanged('diverged',recovered);
    console.log('Doubao placeholders: verified matching pair only, rollback, idempotence and later turns OK');

    sid='12345678901234567';
    save();
    const many=Array.from({length:1373},(_,i)=>({query:'Q-'+i,response:'A-'+i}));
    many[1370].response=prefix;
    await reset([{provider:'doubao',item:{type:'user_message',messageId:'first',text:many[0].query}}]);
    assert.equal(replay(many.slice(0,1371)),'appended');
    const old=await read();
    assert.equal(old.length,2742);
    many[1370].response+=suffix;
    assert.equal(replay(many),'appended');
    const rows=await read();
    assert.equal(rows.length,2746);
    assert.deepEqual(rows.slice(0,2741),old.slice(0,2741));
    assert.equal(rows[2741].item.messageId,old[2741].item.messageId);
    assert.equal(rows[2741].item.text,many[1370].response);
    await unchanged('unchanged',many);
    console.log('Doubao long history: 1371 to 1373 turns, 38 to 779 chars, earlier 2741 rows intact OK');
  } finally {
    await timeline.close();
    store.close();
  }
}

const tmp=fs.realpathSync(os.tmpdir());
const root=fs.realpathSync(fs.mkdtempSync(path.join(tmp,'paseo-doubao-replay-')));
assert.equal(path.dirname(root),tmp);
assert.match(path.basename(root),/^paseo-doubao-replay-/);
test(root).finally(()=>fs.rmSync(root,{recursive:true,force:true}))
  .catch(error=>{console.error(error);process.exitCode=1;});
