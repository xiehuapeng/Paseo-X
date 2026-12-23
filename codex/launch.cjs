'use strict';
// Paseo runs one stdio app-server per Codex agent.
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');

let [exe, ...args] = process.argv.slice(2);
if (!fs.existsSync(exe) && /\\WindowsApps\\OpenAI\.Codex_[^\\]+\\app\\resources\\codex\.exe$/i.test(exe)) {
  const dir = execFileSync('powershell.exe', ['-NoProfile', '-Command',
    '(Get-AppxPackage -Name OpenAI.Codex).InstallLocation'], {windowsHide: true, encoding:'utf8'}).trim();
  exe = path.join(dir, 'app', 'resources', 'codex.exe');
}
const env = {...process.env};
if (/codex-x86_64-pc-windows-msvc\.exe$/i.test(exe)) {
  // A standalone WinGet CLI cannot use a Store-only sandbox provisioning service.
  delete env.CODEX_WINDOWS_REGISTERED_CORE;
  delete env.CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY;
}
const opts = {env, windowsHide:true};
if (args[0] !== 'app-server' || args.includes('--listen')) {
  spawn(exe, args, {...opts, stdio:'inherit'}).on('exit', code => process.exit(code ?? 1));
  return;
}

// Keep the machine's proxy when its Windows sandbox already permits that port.
const marker = path.join(env.CODEX_HOME || path.join(require('node:os').homedir(),'.codex'),'.sandbox','setup_marker.json');
const ports = fs.existsSync(marker) ? JSON.parse(fs.readFileSync(marker,'utf8')).proxy_ports : undefined;
const localProxy = !ports || ports.includes(7897) ? [] : ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY'].filter(k =>
  /^(https?|socks5h?):\/\/(127\.0\.0\.1|localhost|\[::1\]):7897\/?$/i.test(env[k] || ''));
const sandbox = {workspaceWrite:'workspace-write', readOnly:'read-only', dangerFullAccess:'danger-full-access'};
const modes = {'read-only':'readOnly', auto:'workspaceWrite', 'auto-review':'workspaceWrite', 'full-access':'dangerFullAccess'};
function savedMode(id) {
  const {PASEO_HOME:home, PASEO_AGENT_ID:aid} = process.env;
  if (!home || !/^[0-9a-f-]{36}$/i.test(aid || '')) return;
  const dir = path.join(home,'agents');
  for (const entry of fs.readdirSync(dir, {withFileTypes:true})) {
    if (!entry.isDirectory()) continue;
    const file = path.join(dir,entry.name,aid+'.json');
    if (!fs.existsSync(file)) continue;
    const a = JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    if (a.id !== aid || a.provider !== 'codex' || a.persistence?.sessionId !== id) continue;
    const mode = a.config?.modeId;
    if (!Object.hasOwn(modes,mode) || (a.lastModeId && a.lastModeId !== mode)) return;
    return {sandbox:sandbox[modes[mode]], approvalPolicy:mode === 'full-access' ? 'never':'on-request',
      approvalsReviewer:mode === 'auto-review' ? 'auto_review':'user'};
  }
}
function prepare(p) {
  const c = p.config || {};
  if (p.threadId && !p.sandbox && !p.approvalPolicy && !p.approvalsReviewer && !p.permissions &&
      !c.sandbox_mode && !c.approval_policy && !c.permissions && !c.default_permissions) {
    Object.assign(p,savedMode(p.threadId));
  }
  if (localProxy.length && ['workspace-write','read-only'].includes(p.sandbox)) {
    const policy = c.shell_environment_policy || {};
    p.config = {...c,shell_environment_policy:{...policy,exclude:[...new Set([...(policy.exclude || []),...localProxy])]}};
  }
}
function key(t,a,r) { return JSON.stringify([t,a,r ?? 'user']); }
function effective(r) { return key(r.sandbox?.type,r.approvalPolicy,r.approvalsReviewer); }
let init, root, server, serial = 0, closing = false;
const requests = new Map(), pending = new Set(), terminals = new Set();
const inflight = new Set(), turns = new Set();
let revision = 0, parked = false, queue = Promise.resolve();
const idle = require('./idle.cjs').watch({
  home:env.PASEO_HOME || path.join(require('node:os').homedir(),'.paseo'), agentId:env.PASEO_AGENT_ID,
  snapshot:()=>({
    child:!closing && !parked && !server?.replaced && !root?.params.ephemeral && server,
    threadId:root?.id, revision, parked,
    busy:!!(root?.fresh || root?.first || inflight.size || pending.size || terminals.size || turns.size || requests.size)
  }),
  park(child) {
    // Drain this private app-server. Requests arriving during shutdown wait for close.
    parked = true;
    child.replaced = true;
    queue = once(child,'close').then(()=>{server = undefined;});
    child.stdin.end();
    return queue;
  }
});
if (idle) {
  setInterval(()=>idle.tick().catch(()=>{}),1000).unref();
  process.on('exit',idle.clear);
}
const print = raw => process.stdout.write(raw+'\n');
function start() {
  const child = spawn(exe,args,{...opts,stdio:['pipe','pipe','inherit']});
  const internal = new Map();
  child.send = raw => child.stdin.write(raw+'\n');
  child.call = (method,params) => new Promise((resolve,reject) => {
    const id = 'paseo-local-'+(++serial);
    internal.set(id, {resolve,reject});
    child.send(JSON.stringify({id,method,params}));
  });
  child.stdin.on('error', () => child.kill());
  createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return print(raw); }
    if (!m.method && internal.has(m.id)) {
      const q = internal.get(m.id);
      internal.delete(m.id);
      if (m.error) q.reject(new Error(m.error.message));
      else q.resolve(m.result);
      return;
    }
    if (!m.method) inflight.delete(m.id);
    if (m.method && m.id != null) pending.add(m.id);
    if (m.method === 'turn/started') turns.add(m.params.turn.id);
    if (m.method === 'turn/completed') turns.delete(m.params.turn.id);
    if (m.method === 'turn/started' || m.method === 'turn/completed' || (m.method && m.id != null)) {
      revision++;
      idle?.activity();
    }
    if (m.method === 'item/started' && m.params.item?.type === 'commandExecution') terminals.add(m.params.item.id);
    if (m.method === 'item/completed') terminals.delete(m.params.item?.id);
    if (root?.first && ((m.method === 'turn/started' && m.params.threadId === root.id) ||
        (!m.method && m.id === root.first.id))) {
      if (!m.error) {
        root.mode = root.first.mode;
        root.fresh = false;
      }
      delete root.first;
    }
    if (!m.method && requests.has(m.id)) {
      const saved = requests.get(m.id);
      requests.delete(m.id);
      if(saved.expected && !m.error && m.result?.thread?.id!==saved.expected) {
        print(JSON.stringify({id:m.id,error:{code:-32603,message:'Codex 恢复的会话不匹配'}}));
        return;
      }
      if (m.result?.thread && (!root || root.id === m.result.thread.id)) {
        root = {id:m.result.thread.id, ...saved, mode:effective(m.result)};
        parked = false;
        idle?.activity();
      }
    }
    print(raw);
  });
  child.on('close',code => {
    for (const q of internal.values()) q.reject(new Error('Codex app-server exited'));
    if (child === server && !child.replaced) process.exit(code ?? 1);
  });
  return child;
}

async function restart() {
  server = start();
  await server.call('initialize',init);
  server.send('{"method":"initialized","params":{}}');
}

async function change(p, target) {
  // V2 has no direct child permission setter. Its in-memory snapshots survive unsubscribe.
  const busy = 'Codex 仍有任务、终端或待审批请求，待会话空闲后请重试权限切换。';
  if (pending.size || terminals.size || requests.size) throw new Error(busy);
  let cursor;
  do {
    const page = await server.call('thread/loaded/list',{cursor});
    for (const threadId of page.data) {
      const {thread} = await server.call('thread/read',{threadId,includeTurns:false});
      if (!['idle','notLoaded'].includes(thread.status?.type)) throw new Error(busy);
    }
    cursor = page.nextCursor;
  } while (cursor);
  if (pending.size || terminals.size || requests.size || closing) throw new Error(busy);
  const {cwd,model,modelProvider,developerInstructions,config} = root.params;
  const resume = {threadId:root.id,cwd,model,modelProvider,developerInstructions,config,excludeTurns:true,
    sandbox:sandbox[p.sandboxPolicy.type],approvalPolicy:p.approvalPolicy,approvalsReviewer:p.approvalsReviewer};
  prepare(resume);
  server.replaced = true;
  server.stdin.end();
  await once(server,'close');
  if (closing) return process.exit(0);
  try {
    await restart();
    const r = await server.call('thread/resume',resume);
    if (r.thread.id !== root.id || effective(r) !== target) throw new Error('Codex 未接受目标权限');
    root.mode = target;
  } catch (e) {
    closing = true;
    server.stdin.end();
    throw e;
  }
}

async function forward(m,raw) {
  const p = m.params;
  if (closing) return;
  // An empty private runtime has no loaded threads or background terminals.
  // Paseo polls both inventories even while the session is idle.
  if (parked && !server && (m.method === 'thread/loaded/list' ||
      (m.method === 'thread/backgroundTerminals/list' && p.threadId === root.id))) {
    inflight.delete(m.id);
    return print(JSON.stringify({id:m.id,result:{data:[],nextCursor:null}}));
  }
  if (!server) await restart();
  if (parked && p?.threadId === root.id && (m.method === 'thread/resume' || m.method === 'turn/start')) {
    idle.clear();
  }
  // Paseo normally checks thread/loaded/list and resumes before sending. Also cover
  // a direct turn that raced the idle boundary between that check and turn/start.
  if (parked && m.method === 'turn/start' && p.threadId === root.id) {
    const {cwd,model,modelProvider,developerInstructions,config} = root.params;
    const [type,approvalPolicy,approvalsReviewer] = JSON.parse(root.mode);
    const resume = {threadId:root.id,cwd,model,modelProvider,developerInstructions,config,excludeTurns:true,
      sandbox:sandbox[type],approvalPolicy,approvalsReviewer};
    prepare(resume);
    const r = await server.call('thread/resume',resume);
    if (r.thread.id !== root.id || effective(r) !== root.mode) throw new Error('无法按原会话和权限继续，请重试。');
    parked = false;
    idle?.activity();
  }
  if (m.method === 'initialize') init = p;
  if (m.method === 'thread/start' || m.method === 'thread/resume') {
    let expected;
    if (!root && m.method==='thread/start' && process.env.PASEO_AGENT_ID) {
      try { expected=require('../sync/handoff.cjs').startCodex(m); }
      catch { throw new Error('无法核实原 Codex 会话。请检查占用或历史差异后再切换。'); }
    }
    requests.set(m.id,{params:{...p}, fresh:m.method === 'thread/start',expected});
    prepare(p);
    raw = JSON.stringify(m);
  }
  if (m.method === 'command/exec' && localProxy.length && ['workspaceWrite','readOnly'].includes(p.sandboxPolicy?.type)) {
    p.env ??= {};
    for (const k of localProxy) if (!Object.hasOwn(p.env,k)) p.env[k] = null;
    raw = JSON.stringify(m);
  }
  if (m.method === 'turn/start' && root && p.threadId === root.id && !root.params.ephemeral) {
    if (process.env.PASEO_AGENT_ID) {
      try { if(require('../sync/handoff.cjs').enhance('codex',p.input)) raw=JSON.stringify(m); }
      catch { throw new Error('上下文补充失败，本轮未发送。'); }
    }
    const target = sandbox[p.sandboxPolicy?.type] && p.approvalPolicy && !p.permissions
      ? key(p.sandboxPolicy.type,p.approvalPolicy,p.approvalsReviewer) : undefined;
    if (root.fresh) {
      // Before the first turn there is no rollout to resume and no child to retarget.
      if (root.first) throw new Error('Codex 首轮正在启动，请等待启动完成。');
      const overridden = p.permissions || p.sandboxPolicy || p.approvalPolicy || p.approvalsReviewer;
      root.first = {id:m.id, mode:overridden ? target : root.mode};
    } else if (target && target !== root.mode) await change(p,target);
  }
  if (!closing) server.send(raw);
}
server = start();
const input = createInterface({input:process.stdin,crlfDelay:Infinity});
input.on('line',raw => {
  let m;
  try { m=JSON.parse(raw); } catch { return; }
  revision++;
  if (m.method && m.id != null) inflight.add(m.id);
  if (m.method === 'turn/start' || !m.method) idle?.activity();
  if (!m.method && pending.delete(m.id)) return server.send(raw);
  queue = queue.then(() => forward(m,raw)).catch(e => {
    inflight.delete(m.id);
    requests.delete(m.id);
    print(JSON.stringify({id:m.id,error:{code:-32603,message:e.message}}));
  });
});
input.on('close', () => { closing = true; server?.stdin.end(); });
