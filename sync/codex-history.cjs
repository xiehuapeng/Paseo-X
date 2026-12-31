'use strict';
// Read the Desktop projection without resuming a thread that Desktop still owns.
// A parked launcher leaves the Paseo agent idle. Never reload it to import history.
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'), path=require('node:path');
const {pathToFileURL}=require('node:url');

// Older Paseo clients prefixed consecutive assistant messages with this divider.
const sameText=(text,native)=>native!==undefined && (text===native || text==='\n\n---\n\n'+native);

function checkPrefix(rows, prompts, finals) {
  const replies=[];
  const finalAt=new Map(Array.from(finals,([index,{entry}])=>[entry.item.messageId,index]));
  let rejectedTail=false;
  for (const [i,{item,providerMessageId,providerPromptText,rejected,turnId,provider}] of rows.entries()) {
    if (item.type==='user_message') {
      rejectedTail=!!rejected;
      if (rejected) continue;
      const prompt=prompts[replies.length];
      if (!prompt || !prompt.messageId || (providerMessageId??item.messageId)!==prompt.messageId ||
          (providerPromptText??item.text)!==prompt.text || (item.clientMessageId && !providerMessageId)) return;
      replies.push([]);
    } else if (item.type==='assistant_message') {
      const index=finalAt.get(item.messageId);
      if (index!==undefined && index!==replies.length) return;
      if (!replies.length) continue;
      const stored=replies.at(-1);
      if (index!==undefined && stored.at(-1)?.messageId===item.messageId) {
        // A streamed final can span consecutive visible rows even with a gap in sequence numbers.
        const previous=rows[i-1];
        if (previous.item.type!=='assistant_message' || previous.turnId!==turnId ||
            previous.provider!==provider) return;
        stored.at(-1).text+=item.text;
      } else {
        stored.push({...item});
      }
    }
  }
  const count=replies.length;
  let missing;
  for (const [index,{entry,comments,continuation}] of finals) {
    if (index>count) continue;
    const stored=replies[index-1];
    const answer=entry.item;
    const pos=stored.findIndex(message=>message.messageId===answer.messageId);
    const unknown=message=>!message.messageId || !sameText(message.text,comments.get(message.messageId));
    if (pos!==-1) {
      if (!sameText(stored[pos].text,answer.text) || stored.slice(pos+1).some(unknown)) return;
      continue;
    }
    // Never insert into a past turn, or mistake an unrelated answer for a progress update.
    if (index!==count || rejectedTail || stored.some(unknown)) return;
    // A resumed turn with no new prompt can start immediately after the last stored tool.
    const last=rows.at(-1).item;
    missing=continuation && last.type==='tool_call' && last.callId===continuation.after
      ? continuation.entries : [entry];
  }
  return {count,missing};
}

async function main() {
  const [server, file, agentId, threadId, expected, home, owner='0', updatedAt] = process.argv.slice(2);
  const wrapperPid = Number(owner);
  const lock=path.join(require('node:os').homedir(),'.codex','thread-writer-locks',threadId+'.lock');
  function eligible() {
    try {
      const read = name => JSON.parse(fs.readFileSync(name,'utf8').replace(/^\uFEFF/,''));
      const a = read(file);
      if (a.id!==agentId || a.provider!=='codex' || a.persistence?.sessionId!==threadId ||
          (a.persistence.provider && a.persistence.provider!=='codex') ||
          a.archivedAt || a.internal || a.background || a.parentAgentId || a.labels?.['paseo.parent-agent-id'] ||
          a.activeTurn || a.waitingOn || a.localWaitingOn || a.nextTurnPending ||
          a.pendingPermissions?.length || a.backgroundWork?.count ||
          a.previousSessions?.some(p=>p.provider==='codex' && p.sessionId===threadId)) return;
      if (wrapperPid===0) return a.lastStatus==='closed' ? a : undefined;
      if (owner.startsWith('stored:')) {
        return a.lastStatus==='idle' && !a.resumeOnStartup && a.updatedAt===owner.slice(7) &&
          !fs.existsSync(lock) && !fs.existsSync(path.join(home,'paseo-x','idle',threadId+'.json')) ? a : undefined;
      }
      if (a.lastStatus!=='idle' || !Number.isInteger(wrapperPid) || wrapperPid<1) return;
      const marker = read(path.join(home,'paseo-x','idle',threadId+'.json'));
      if (marker.pid!==0 || marker.parked!==true || marker.wrapperPid!==wrapperPid ||
          marker.agentId!==agentId || marker.threadId!==threadId) return;
      try {
        process.kill(wrapperPid,0); // Signal 0 checks liveness without sending a signal.
      } catch (error) {
        // A parked launcher can exit before clearing its marker. Recheck the idle snapshot at commit.
        if (error.code!=='ESRCH' || marker.busy!==false || !updatedAt || a.updatedAt!==updatedAt ||
            a.resumeOnStartup || fs.existsSync(lock)) return;
      }
      return a;
    } catch { return; }
  }
  const changed = () => console.log(JSON.stringify({state:'changed'}));
  const api=part=>import(pathToFileURL(path.join(server,'dist/server/server/agent',part)).href);
  if (JSON.parse(fs.readFileSync(path.join(server,'package.json'),'utf8')).version!=='0.22.1')
    throw Error('unsupported version');
  const {threadItemToTimeline}=await api('providers/codex-app-server-agent.js');
  const {createStoredAgentTimeline}=await api('timeline/index.js');
  const agent=eligible();
  if (!agent) return changed();
  const history=path.join(require('node:os').homedir(),'.codex','thread_history_1.sqlite');
  const native=new DatabaseSync(history,{readOnly:true});
  const entries=[], prompts=[], finals=new Map();
  const turns=db=>db.prepare(`SELECT turn_id,status,final_agent_item_id FROM thread_turns
    WHERE thread_id=? ORDER BY rollout_ordinal`).all(threadId);
  let snapshot;
  try {
    native.exec('BEGIN');
    // The timeline mapper drops phase. Use the final item selected by the completed turn.
    snapshot=turns(native);
    if (!['completed','interrupted','failed'].includes(snapshot.at(-1)?.status)) return changed();
    const completed=new Map(snapshot.filter(t=>t.status==='completed').map(t=>[t.turn_id,t.final_agent_item_id]));
    const interrupted=new Set(snapshot.filter(t=>t.status==='interrupted').map(t=>t.turn_id));
    const rows=native.prepare(`SELECT turn_id,item_id,item_json,created_at_ms FROM thread_items
      WHERE thread_id=? ORDER BY rollout_ordinal`).iterate(threadId);
    let comments=new Map(), turnId, resumeAt;
    for (const row of rows){
      if (row.turn_id!==turnId) {
        resumeAt=interrupted.has(turnId) ? entries.length : undefined;
        turnId=row.turn_id;
      }
      const raw=JSON.parse(row.item_json);
      const item=await threadItemToTimeline(raw,{cwd:agent.cwd});
      if (!item)continue;
      const entry={item,provider:'codex',timestamp:new Date(row.created_at_ms).toISOString()};
      if (item.type==='user_message') {
        if (!item.text.trim()) return changed();
        prompts.push(item);
        comments=new Map();
        resumeAt=undefined;
      } else if (completed.get(row.turn_id)===row.item_id) {
        if (!prompts.length || raw.type!=='agentMessage' || item.type!=='assistant_message' || !item.messageId ||
            !item.text.trim() || finals.has(prompts.length)) return changed();
        const prior=resumeAt ? entries[resumeAt-1].item : undefined;
        const continuation=prior?.type==='tool_call' && prior.callId
          ? {after:prior.callId,entries:[...entries.slice(resumeAt),entry]} : undefined;
        finals.set(prompts.length,{entry,comments,continuation});
      } else if (['agentMessage','imageView','imageGeneration'].includes(raw.type) &&
                 item.type==='assistant_message' && item.messageId) {
        // Codex renders tool images as assistant messages. Verify their mapped ID and Markdown too.
        comments.set(item.messageId,item.text);
      }
      entries.push(entry);
    }
    if (finals.size!==completed.size) return changed();
  } finally {native.close()}
  const users=prompts.length;
  if (users!==Number(expected)) return changed();
  const db=new DatabaseSync(path.join(home,'paseo.db'));
  const prepared=new Map();
  const sql={};
  for (const method of ['run','get','iterate','all'])sql[method]=(query,...args)=>{
    if (!prepared.has(query))prepared.set(query,db.prepare(query));
    return prepared.get(query)[method](...args);
  };
  const access=fn=>fn(sql);
  const timeline=createStoredAgentTimeline({read:access,write:access});
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
    const ready = () => !sql.get('SELECT 1 FROM agent_message_queue_items WHERE recipient_id=? LIMIT 1',agentId) && eligible();
    const rollback = (state='changed') => { db.exec('ROLLBACK'); console.log(JSON.stringify({state})); };
    const live=ready();
    if (!live) return rollback();
    const scope={agentId};
    const head=await timeline.describe(scope);
    if (!head || head.rewind || head.providerSwitch ||
        (live.previousSessions?.length && !head.activeSegmentStartSeq)) return rollback();
    const inspect=async()=>checkPrefix((await timeline.readRows(scope))
      .filter(row=>row.seqStart>head.activeSegmentStartSeq),prompts,finals);
    const before=await inspect();
    if (!before) return rollback('diverged');
    // Official reconciliation starts at the next prompt and skips a missing trailing answer.
    if (before.missing) await timeline.append(scope,before.missing);
    const result=await timeline.reconcileProviderHistory(scope,entries,{publish:()=>{}});
    if (!['appended','unchanged'].includes(result.kind)) return rollback(result.kind);
    const after=await inspect();
    if (!after || after.missing || after.count!==users) return rollback('diverged');
    const count=after.count;
    if (result.kind==='unchanged' && !before.missing){
      db.exec('ROLLBACK');
      console.log(JSON.stringify({state:'unchanged',count,users}));
      return;
    }
    const current=new DatabaseSync(history,{readOnly:true});
    try {
      if (JSON.stringify(turns(current))!==JSON.stringify(snapshot)) return rollback();
    } finally {current.close()}
    if (!ready()) return rollback();
    db.exec('COMMIT');
    console.log(JSON.stringify({state:'appended',count,users}));
  } finally {db.close()}
}
main().catch(e=>{console.error(e.name, e.code||'',String(e.message).slice(0,140),e.stack?.split('\n')[1]?.slice(0,170));process.exitCode=1});
