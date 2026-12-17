'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');

function invoke(action,provider,value) {
  const python=fs.readFileSync(path.join(__dirname,'python-path.txt'),'utf8').trim();
  const raw=execFileSync(python,['-E','-s','-B','-X','utf8',path.join(__dirname,'handoff.py'),action,provider],
    {windowsHide:true, input:JSON.stringify(value), encoding:'utf8',timeout:35000,stdio:['pipe','pipe','pipe']});
  return JSON.parse(raw);
}
function bound() {
  return /^[a-f0-9-]{36}$/i.test(process.env.PASEO_AGENT_ID || '');
}
function prior(provider,cwd) {
  if (!bound() || !cwd) return;
  const home=process.env.PASEO_HOME || path.join(require('node:os').homedir(),'.paseo');
  const base=path.join(home,'agents');
  if(!fs.existsSync(base)) return;
  for(const dir of fs.readdirSync(base,{withFileTypes:true})) {
    if(!dir.isDirectory())continue;
    const file=path.join(base,dir.name,process.env.PASEO_AGENT_ID+'.json');
    if(!fs.existsSync(file))continue;
    const a=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    if(!a.previousSessions?.some(s=>s.provider===provider))return;
    return invoke('resume',provider,cwd);
  }
}
function enhance(provider,blocks) {
  const first=blocks?.[0];
  if(!bound() || first?.type!=='text' ||
     !first.text.startsWith('<chat-history-summary>\nChat history from this Paseo conversation before switching from '))return false;
  first.text=invoke('enrich',provider,first.text);
  return true;
}
function startCodex(m) {
  if(m.params.ephemeral)return;
  const sid=prior('codex',m.params.cwd || process.env.PASEO_AGENT_CWD);
  if(!sid)return;
  m.method='thread/resume';
  m.params.threadId=sid;
  m.params.excludeTurns=true;
  delete m.params.ephemeral;
  return sid;
}
function startACP(provider,m) {
  const sid=prior(provider,m.params.cwd);
  if(!sid)return;
  m.method=provider==='dsh'?'session/resume':'session/load';
  m.params.sessionId=sid;
  return sid;
}
module.exports={startCodex,startACP,enhance};
