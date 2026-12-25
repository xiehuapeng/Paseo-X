const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {join} = require('node:path');

const provider = process.argv[2];
const local = process.env.LOCALAPPDATA;
const programs = join(local, 'Programs');
const dsh = process.env.DSH_APP_DIR || join(programs, 'DeepSeek Harness');
const commands = {
  agydesktop: [process.env.AGY_APP_EXE || join(local,'agy','bin','agy.exe'), 'acp', '--app-data-dir', 'antigravity'],
  traecli: [join(programs,'TraeCLI','bin','traex.exe'), 'acp', 'serve'],
  doubao: [join(local,'doubao_cli','app','current','doubao.exe'), 'acp', 'serve'],
  dsh: [join(dsh,'DeepSeek Harness.exe'), '--expose-internals',
    join(dsh, 'resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'),
    '--profile', 'acp', '--patch', join(__dirname,'dsh-model.yml')],
};
const [binary,...args] = commands[provider];
const env = {...process.env};
if (provider === 'dsh') env.ELECTRON_RUN_AS_NODE = '1';
if(provider==='agydesktop' && process.argv.includes('--version')){
  const result=require('node:child_process').spawnSync(binary,['--version'],{stdio:'inherit',windowsHide:true});
  process.exit(result.status??1);
}
const child = spawn(binary,args,{env,windowsHide:true,stdio:['pipe','pipe','inherit']});
const official = provider==='agydesktop' && process.argv.includes('--app-data-dir');
const probe = (official || env.NO_BROWSER === 'true') && !env.PASEO_AGENT_ID;
function catalogOptions(model){
  const models=catalog.load().models;
  if(!models)return [];
  return [{category:'model',id:'model',name:'Model',type:'select',currentValue:model??models.currentModelId,
    options:models.availableModels.map(m=>({value:m.modelId,name:m.name}))}];
}
const catalog = require('./model-catalog.cjs').forProvider(provider);
const opening = new Set();
const restored = new Map();
const send = msg => process.stdout.write(JSON.stringify(msg)+'\n');
const answer = (id,result) => send({jsonrpc:'2.0',id,result});
const doubao = provider==='doubao' ? require('./doubao.cjs')(binary,send,answer) : null;
const input = createInterface({input:process.stdin,crlfDelay:Infinity});
const output = createInterface({input:child.stdout,crlfDelay:Infinity});
const pending = new Map();
let replay;
function startReplay(id, sessionId) {
  const ids = require('node:path').join(env.PASEO_HOME || require('node:path').join(require('node:os').homedir(),'.paseo'),
    'native-sync-ids', require('node:crypto').createHash('sha256').update(sessionId).digest('hex')+'.json');
  const fs = require('node:fs');
  const map=fs.existsSync(ids)?JSON.parse(fs.readFileSync(ids,'utf8')):[];
  replay={id,sessionId,ids:map.ids??map,ends:map.ends,index:-1,chunk:false,text:''};
}
function replayId() {
  return replay.ids[replay.index] || 'native:'+replay.sessionId+':'+replay.index;
}
const idle = provider==='dsh' ? require('./dsh-idle.cjs')(
  msg=>child.stdin.write(JSON.stringify(msg)+'\n'),send
) : null;
input.on('line',line=>{
  const msg=JSON.parse(line);
  // Paseo uses session/new for catalog discovery. Never allocate a durable chat for this.
  if(probe && msg.method==='session/new') {
    if(doubao)return doubao.catalog(msg.id);
    return answer(msg.id,{sessionId:'paseo-catalog',...catalog.load(),...(official?{configOptions:catalogOptions()}: {})});
  }
  if(probe && msg.params?.sessionId==='paseo-catalog') {
    if (msg.id != null) answer(msg.id,official?{configOptions:catalogOptions(msg.params.value)}:{});
    return;
  }
  if(doubao && msg.params?.sessionId?.startsWith('dbw-'))return doubao.handle(msg);
  if(!probe && (msg.method==='session/new'||msg.method==='session/load'))opening.add(msg.id);
  if(!probe && env.PASEO_AGENT_ID && ['dsh','agydesktop'].includes(provider)) {
    try {
      if(msg.method==='session/new') {
        const sid=require('../sync/handoff.cjs').startACP(provider,msg);
        if(sid){restored.set(msg.id,sid);line=JSON.stringify(msg);}
      } else if(msg.method==='session/prompt' && require('../sync/handoff.cjs').enhance(provider,msg.params.prompt)) {
        line=JSON.stringify(msg);
      }
    } catch {
      opening.delete(msg.id);
      return send({jsonrpc:'2.0',id:msg.id,error:{code:-32603,message:'无法核实原会话或交接记录，请检查占用和历史差异。'}});
    }
  }
  if(!restored.has(msg.id) && msg.method==='session/load' && ['dsh','agydesktop'].includes(provider))
    startReplay(msg.id,msg.params.sessionId);
  if(provider==='dsh' && msg.id!=null && msg.method) {
    pending.set(msg.id,{method:msg.method,sessionId:msg.params?.sessionId});
    if(msg.method==='session/load')msg.method='session/resume';
    if(idle.request(msg,()=>pending.delete(msg.id)))return;
    line=JSON.stringify(msg);
  }
  child.stdin.write(line+'\n');
});
output.on('line',line=>{
  if(opening.size){
    const envelope=JSON.parse(line);
    // Loading a previous ACP thread can replay it. Paseo already owns those rows.
    if(restored.size && envelope.method==='session/update' &&
        [...restored.values()].includes(envelope.params.sessionId)) return;
    if(!envelope.method && restored.has(envelope.id)) {
      const sid=restored.get(envelope.id);
      restored.delete(envelope.id);
      if(envelope.result) {
        if(envelope.result.sessionId && envelope.result.sessionId!==sid) {
          delete envelope.result;
          envelope.error={code:-32603,message:'恢复的原生会话不匹配'};
        } else envelope.result.sessionId=sid;
        line=JSON.stringify(envelope);
      }
    }
    if(!envelope.method && opening.delete(envelope.id) && envelope.result)
      catalog.observe(envelope.result);
  }
  if(provider!=='dsh'){
    if(replay) {
      const msg=JSON.parse(line);
      if(msg.method==='session/update' && msg.params?.sessionId===replay.sessionId) {
        const u=msg.params.update;
        const user=u.sessionUpdate==='user_message_chunk';
        if(user&&!replay.chunk){replay.index++;replay.text='';}
        if(user&&!u.messageId)u.messageId=replayId();
        replay.chunk=user;
        if(user && replay.ends && u.content.type==='text'){
          replay.text+=u.content.text;
          const digest=require('node:crypto').createHash('sha256').update(replay.text.trim()).digest('hex');
          if(digest===replay.ends[replay.index])replay.chunk=false;
        }
        return send(msg);
      }
      if(!msg.method&&msg.id===replay.id)replay=null;
    }
    return process.stdout.write(line+'\n');
  }
  const msg=JSON.parse(line);
  if(idle.response(msg))return;
  if(msg.method || !pending.has(msg.id))return send(msg);
  const {method,sessionId}=pending.get(msg.id);
  pending.delete(msg.id);
  if(!msg.result)return send(msg);
  if(method==='initialize' && msg.result.agentCapabilities.sessionCapabilities?.resume) {
    msg.result.agentCapabilities.loadSession=true;
  }
  if(method==='session/list') {
    const ids=new Set(require('./history.cjs').listVisibleIds(env.DSH_HOME));
    msg.result.sessions=msg.result.sessions.filter(s=>ids.has(s.sessionId));
  }
  if(method==='session/load' && require('./history.cjs').listVisibleIds(env.DSH_HOME).includes(sessionId)) {
    for(const {role,text} of require('./history.cjs').readHistory(env.DSH_HOME,sessionId)) {
      const sessionUpdate=role==='user'?'user_message_chunk':'agent_message_chunk';
      if(role==='user')replay.index++;
      const tag=role==='user'?{messageId:replayId()}:{};
      send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate,...tag,content:{type:'text',text}}}});
    }
    replay=null;
  }
  send(msg);
});
input.on('close',()=>{doubao?.cancel();child.stdin.end()});
child.on('close',code=>{process.exitCode=code??1;input.close();process.stdin.unref?.()});
