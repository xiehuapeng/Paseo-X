'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {performance} = require('node:perf_hooks');

const IDLE_MS = 60_000;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const read = file => JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
function publish(file, value) {
  const tmp = file+'.'+process.pid+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(value));
  fs.renameSync(tmp,file);
}

function idleAgent(home, agentId, threadId) {
  const dir = path.join(home,'agents');
  const files = fs.readdirSync(dir,{withFileTypes:true}).filter(d=>d.isDirectory())
    .map(d=>path.join(dir,d.name,agentId+'.json')).filter(fs.existsSync);
  if (files.length !== 1) return false;
  const a = read(files[0]);
  if (a.id !== agentId || a.provider !== 'codex' || a.persistence?.sessionId !== threadId ||
      (a.persistence.provider ?? 'codex') !== 'codex' || a.localWaitingOn ||
      a.lastStatus !== 'idle' || a.archivedAt || a.background || a.internal ||
      a.parentAgentId || a.labels?.['paseo.parent-agent-id'] || a.waitingOn || a.activeTurn ||
      a.pendingPermissions?.length || a.backgroundWork?.count || a.nextTurnPending) return false;
  const {DatabaseSync} = require('node:sqlite');
  const db = new DatabaseSync(path.join(home,'paseo.db'),{readOnly:true});
  try {
    return !db.prepare('SELECT 1 FROM agent_message_queue_items WHERE recipient_id=? LIMIT 1').get(agentId);
  } finally { db.close(); }
}

async function idleThreads(child, root) {
  let cursor, found = false;
  do {
    const page = await child.call('thread/loaded/list',{cursor});
    for (const threadId of page.data) {
      if (threadId === root) found = true;
      const {thread} = await child.call('thread/read',{threadId,includeTurns:false});
      if (thread.id !== threadId || !['idle','notLoaded'].includes(thread.status?.type)) return false;
      const bg = await child.call('thread/backgroundTerminals/list',{threadId});
      if (!Array.isArray(bg.data) || bg.data.length || bg.nextCursor !== null) return false;
    }
    cursor = page.nextCursor;
  } while (cursor);
  return found;
}

// Only this stdio owner can park its own child. The bridge never opens a process for termination.
function watch({home,agentId,snapshot,park,now=()=>performance.now()}) {
  if (!uuid.test(agentId)) return;
  const dir = path.join(home,'paseo-x','idle');
  let last = now(), retry = 0, checking = false, marker, published;
  function clear() {
    if (!marker) return;
    try {
      if (read(marker).wrapperPid === process.pid) fs.unlinkSync(marker);
    } catch {}
    marker = published = undefined;
  }
  async function tick() {
    if (checking) return;
    const {child,threadId,busy,revision,parked} = snapshot();
    if (parked) return;
    if (!child || !uuid.test(threadId)) return clear();
    const pid = child.pid;
    const state = {pid,agentId,threadId,busy,wrapperPid:process.pid};
    if (!published || published.pid !== pid || published.threadId !== threadId || published.busy !== busy) {
      if (published?.threadId !== threadId) clear();
      fs.mkdirSync(dir,{recursive:true});
      marker = path.join(dir,threadId+'.json');
      publish(marker,state);
      published = state;
    }
    const request = fs.readdirSync(dir)
      .filter(n => n.startsWith(threadId+'.') && /^[a-f0-9]{32}\.request$/.test(n.slice(37)))
      .map(n => path.join(dir,n)).find(file => {
        if (fs.existsSync(file.replace(/\.request$/,'.response'))) return false;
        if (Date.now()-fs.statSync(file).mtimeMs > 12_000) return false;
        const r = read(file);
        return r.pid === pid && r.threadId === threadId && r.agentId === agentId;
      });
    if (!request && (busy || now()-last < IDLE_MS || now()<retry)) return;
    const reply = result => {
      if (request && fs.existsSync(request)) publish(request.replace(/\.request$/,'.response'),result);
    };
    checking = true;
    retry = now()+10_000;
    try {
      // Probe outside the input queue. Any concurrent request invalidates the result.
      if (!busy && await idleThreads(child,threadId)) {
        const current = snapshot();
        if (current.child === child && current.threadId === threadId && !current.busy &&
            current.revision === revision && (!request || fs.existsSync(request)) &&
            idleAgent(home,agentId,threadId)) {
          await park(child);
          // The idle daemon may still reference this thread. Only a parked one can
          // import native history without waking the Codex writer.
          published = {...state,pid:0,parked:true};
          publish(marker,published);
          return reply({owner:'none',status:'released'});
        }
      }
      reply({owner:'paseo',status:'busy',reason:'仍有任务、审批、终端或排队消息'});
    } catch {
      reply({owner:'unknown',status:'unavailable',reason:'未能确认会话空闲'});
    } finally { checking = false; }
  }
  return {activity:()=>{last=now();},tick,clear};
}

module.exports = {watch,idleThreads};
