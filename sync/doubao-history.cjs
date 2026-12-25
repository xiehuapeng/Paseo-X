'use strict';
// A CLI-only export has no per-message IDs. Compare the complete prefix before
// appending a missing final reply or whole new turns to the existing timeline.
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'), path=require('node:path');
const {pathToFileURL}=require('node:url');
const missing='〔豆包未提供提问文本〕';

function tail(rows, turns, sid, headSeq, repairs) {
  const stored=[];
  for (const [position,row] of rows.entries()) {
    const {item,provider,providerPromptText,rejected}=row;
    if (rejected || (provider && provider!=='doubao') || item.type==='provider_switch') return;
    if (item.type==='user_message' || (item.type==='tool_call' && item.name==='agent_message' && providerPromptText)) {
      const i=stored.length, turn=turns[i], query=providerPromptText??item.text;
      if (!query || !turn) return;
      const repair=query.trim()!==turn.query.trim();
      if (repair) {
        const reply=rows[position+1];
        if (!repairs || !sid.startsWith('dbw-') || turn.recovered!==true ||
            provider!=='doubao' || providerPromptText!=null || item.type!=='user_message' ||
            item.text!==missing || item.messageId!=='native:'+sid+':'+i ||
            reply?.provider!=='doubao' || reply.item.type!=='assistant_message' ||
            reply.item.messageId!=='doubao:'+sid+':'+i || !turn.response.trim() ||
            reply.item.text!==turn.response) return;
        repairs.push({seq:row.seqStart,text:turn.query});
      }
      stored.push({response:null,repair});
    } else if (item.type==='assistant_message') {
      if (!stored.length) return;
      if (stored.at(-1).repair && stored.at(-1).response!==null) return;
      stored.at(-1).response=item.text;
    }
  }
  const append=[];
  const answer=i=>append.push({provider:'doubao',item:{
    type:'assistant_message',messageId:turns[i].answerId||'doubao:'+sid+':'+i,text:turns[i].response,
  }});
  for (const [i,{response}] of stored.entries()) {
    const expected=turns[i].response.trim();
    if (response===null) {
      if (!expected) continue;
      if (i!==stored.length-1) return;
      answer(i);
    } else if (response.trim()!==expected && response.replace(/^\n\n---\n\n/,'').trim()!==expected) {
      const last=rows.at(-1);
      const {messageId}=last.item;
      if (i!==stored.length-1 || last.item.type!=='assistant_message' || last.seqEnd!==headSeq ||
          !messageId || (turns[i].answerId && turns[i].answerId!==messageId) ||
          !response.trim() || !turns[i].response.startsWith(response)) return;
      // Matching turn and message IDs let Paseo fold this chunk into the existing reply.
      append.push({provider:'doubao',turnId:last.turnId,item:{
        type:'assistant_message',messageId,text:turns[i].response.slice(response.length),
      }});
    }
  }
  for (let i=stored.length;i<turns.length;i++) {
    append.push({provider:'doubao',item:{
      type:'user_message',messageId:turns[i].userId||'native:'+sid+':'+i,text:turns[i].query,
    }});
    if (turns[i].response.trim()) answer(i);
  }
  return append;
}

async function main() {
  const [server,file,agentId,sid,home,updatedAt]=process.argv.slice(2);
  const turns=JSON.parse(fs.readFileSync(0,'utf8'));
  if (!Array.isArray(turns) || !turns.length || turns.some(t=>
    typeof t?.query!=='string' || !t.query.trim() || typeof t.response!=='string')) return 'diverged';
  if (JSON.parse(fs.readFileSync(path.join(server,'package.json'),'utf8')).version!=='0.22.1')
    throw Error('unsupported version');
  const {createStoredAgentTimeline}=await import(pathToFileURL(
    path.join(server,'dist/server/server/agent/timeline/index.js')).href);
  const db=new DatabaseSync(path.join(home,'paseo.db'));
  const sql={};
  for (const method of ['run','get','iterate','all'])
    sql[method]=(query,...args)=>db.prepare(query)[method](...args);
  const access=fn=>fn(sql);
  const timeline=createStoredAgentTimeline({read:access,write:access});
  const scope={agentId};
  function ready() {
    const a=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    return a.id===agentId && a.provider==='doubao' && a.persistence?.sessionId===sid &&
      (!a.persistence.provider || a.persistence.provider==='doubao') && a.updatedAt===updatedAt &&
      ['closed','idle'].includes(a.lastStatus) && !a.archivedAt && !a.internal && !a.background &&
      !a.parentAgentId && !a.activeTurn && !a.waitingOn && !a.localWaitingOn && !a.nextTurnPending &&
      !a.pendingPermissions?.length && !a.backgroundWork?.count && !a.previousSessions?.length &&
      !sql.get('SELECT 1 FROM agent_message_queue_items WHERE recipient_id=? LIMIT 1',agentId);
  }
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
    if (!ready()) return 'changed';
    const head=await timeline.describe(scope);
    if (!head || head.rewind || head.providerSwitch || head.activeSegmentStartSeq) return 'changed';
    const rows=await timeline.readRows(scope);
    if (rows.some(r=>r.item.type==='user_message' && r.item.clientMessageId && !r.providerMessageId))
      return 'changed';
    const repairs=[];
    const entries=tail(rows,turns,sid,head.seq,repairs);
    if (!entries) return 'diverged';
    if (!entries.length && !repairs.length) return 'unchanged';
    for (const {seq,text} of repairs) {
      const result=sql.run(`UPDATE timeline_rows SET row=json_set(row,'$.item.text',?)
        WHERE scope_id=(SELECT id FROM timeline_scopes WHERE agent_id=? AND subagent_id IS NULL)
          AND seq_start=? AND item_type='user_message' AND retired_by IS NULL
          AND json_extract(row,'$.item.text')=?`,text,agentId,seq,missing);
      if (result.changes!==1) return 'diverged';
    }
    if (entries.length) await timeline.append(scope,entries);
    // Re-read without allowing repairs so a failed correction or truncated append rolls back.
    if (tail(await timeline.readRows(scope),turns,sid)?.length!==0) return 'diverged';
    if (!ready()) return 'changed';
    db.exec('COMMIT');
    return 'appended';
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
}
main().then(state=>console.log(JSON.stringify({state})))
  .catch(e=>{console.error(e.name,e.code||'');process.exitCode=1;});
