'use strict';
// Read the Desktop projection without resuming a thread that Desktop still owns.
// A parked launcher leaves the Paseo agent idle. Never reload it to import history.
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'), path=require('node:path');
const {pathToFileURL}=require('node:url');
async function main() {
  const [server, file, agentId, threadId, expected, home, owner='0'] = process.argv.slice(2);
  const wrapperPid = Number(owner);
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
      if (a.lastStatus!=='idle' || !Number.isInteger(wrapperPid) || wrapperPid<1) return;
      const marker = read(path.join(home,'paseo-x','idle',threadId+'.json'));
      if (marker.pid!==0 || marker.parked!==true || marker.wrapperPid!==wrapperPid ||
          marker.agentId!==agentId || marker.threadId!==threadId) return;
      process.kill(wrapperPid,0); // Signal 0 checks liveness without sending a signal.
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
  const native=new DatabaseSync(path.join(require('node:os').homedir(),'.codex','thread_history_1.sqlite'),{readOnly:true});
  const entries=[];
  let users=0;
  try {
    const rows=native.prepare('SELECT item_json,created_at_ms FROM thread_items WHERE thread_id=? ORDER BY rollout_ordinal').iterate(threadId);
    for (const row of rows){
      const item=await threadItemToTimeline(JSON.parse(row.item_json),{cwd:agent.cwd});
      if (!item)continue;
      if (item.type==='user_message')users++;
      entries.push({item,provider:'codex',timestamp:new Date(row.created_at_ms).toISOString()});
    }
  } finally {native.close()}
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
    const rollback = () => { db.exec('ROLLBACK'); return changed(); };
    const live=ready();
    if (!live) return rollback();
    const scope={agentId};
    const head=await timeline.describe(scope);
    if (live.previousSessions?.length && !head?.activeSegmentStartSeq) throw Error('no segment boundary');
    const result=await timeline.reconcileProviderHistory(scope,entries,{publish:()=>{}});
    const count=sql.get("SELECT count(*) AS n FROM timeline_rows r JOIN timeline_scopes s ON r.scope_id=s.id WHERE s.agent_id=? AND s.subagent_id IS NULL AND (s.active_segment_start_seq=0 OR r.seq_start>s.active_segment_start_seq) AND r.retired_by IS NULL AND r.item_type='user_message' AND coalesce(json_extract(r.row,'$.rejected'),0)=0",agentId).n;
    if (!ready()) return rollback();
    if (result.kind!=='appended'||count!==users){
      db.exec('ROLLBACK');
      console.log(JSON.stringify({state:count===users?result.kind:'count_mismatch',count,users}));
      return;
    }
    db.exec('COMMIT');
    console.log(JSON.stringify({state:'appended',count,users}));
  } finally {db.close()}
}
main().catch(e=>{console.error(e.name, e.code||'',String(e.message).slice(0,140),e.stack?.split('\n')[1]?.slice(0,170));process.exitCode=1});
