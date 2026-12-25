'use strict';
const {execFile} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const {join} = require('node:path');
const run = require('node:util').promisify(execFile);

// ACP sessions keep their native UUID. Only CLI-only history uses dbw- handles.
module.exports = function doubao(binary,send,answer) {
  const options = {windowsHide:true,maxBuffer:32*1024*1024};
  let session, pending;
  const cancel = () => pending?.kill();
  const fail = (id,message) => send({jsonrpc:'2.0',id,error:{code:-32603,message}});
  async function models(){
    const {stdout}=await run(binary,['model','list','--json'],options);
    const {models}=JSON.parse(stdout).result;
    return {
      currentModelId:models.find(m=>m.is_default).id,
      availableModels:models.map(({id,name})=>({modelId:id,name})),
    };
  }
  async function catalog(id){
    try { answer(id,{sessionId:'paseo-catalog',models:await models()}); }
    catch { fail(id,'无法读取豆包模型，请检查 doubao auth status --verify 和 doubao model list。'); }
  }
  async function accountFor(tag){
    const {stdout}=await run(binary,['auth','status'],options);
    const uid=stdout.match(/^用户 ID[：:]\s*(\d+)\s*$/m)?.[1];
    if(uid && createHash('sha256').update('doubao:'+uid).digest('hex').slice(0,16)===tag)return uid;
  }
  function update(sessionId,sessionUpdate,text,messageId){
    send({jsonrpc:'2.0',method:'session/update',params:{sessionId,
      update:{sessionUpdate,content:{type:'text',text},messageId}}});
  }
  async function load(id,params,cloud,uid){
    const {sessionId,cwd}=params;
    const [{stdout},choices]=await Promise.all([
      run(binary,['--export',cloud],options),models()
    ]);
    const rows=JSON.parse(stdout).filter(t=>t.query.trim() || t.response.trim());
    if(!rows.length)return fail(id,'豆包没有可读取的对话内容。');
    const sync=join(__dirname,'../sync');
    const python=join(sync,'python-path.txt');
    if(rows.some(t=>!t.query.trim()) && fs.existsSync(python)){
      const request=run(fs.readFileSync(python,'utf8').trim(),
        ['-E','-s','-B','-X','utf8',join(sync,'doubao_reader.py'),'--task-prompts'],{...options,timeout:20000});
      request.child.stdin.end(JSON.stringify({uid,cloud,rows}));
      const prompts=JSON.parse((await request).stdout);
      for(const [i,text] of Object.entries(prompts))rows[i].query=text;
    }
    session={sessionId,cwd,choices,turns:rows.length};
    rows.forEach(({query,response},i)=>{
      update(sessionId,'user_message_chunk',query.trim()?query:'〔豆包未提供提问文本〕','native:'+sessionId+':'+i);
      if(response.trim())update(sessionId,'agent_message_chunk',response,'doubao:'+sessionId+':'+i);
    });
    answer(id,{models:choices});
  }
  async function prompt(id,params,cloud){
    if(params.prompt.some(p=>p.type!=='text'))return fail(id,'豆包历史会话目前仅支持文字续聊。');
    const text=params.prompt.map(p=>p.text).join('\n');
    if(!text.trim() || pending)return fail(id,'请输入文字并等待当前回复结束。');
    // Non-interactive CLI cannot forward approval requests. Keep the strictest permission mode.
    const request=run(binary,['-C',session.cwd,'--resume',cloud,'--permission-mode','ask_always',
      '--model',session.choices.currentModelId,'-p','-','--json'],options);
    pending=request.child;
    pending.stdin.end(text);
    try {
      const result=JSON.parse((await request).stdout);
      if(result.session_id!==cloud || result.is_error || result.type!=='result' ||
          result.permission_denials?.length || !result.result?.content?.trim())
        return fail(id,'豆包未能确认原会话的回复，请在豆包工作中核对。');
      update(session.sessionId,'agent_message_chunk',result.result.content,'doubao:'+session.sessionId+':'+session.turns++);
      answer(id,{stopReason:'end_turn'});
    } catch {
      if(pending.killed)answer(id,{stopReason:'cancelled'});
      else fail(id,'豆包原会话续聊失败。需要工具授权的任务请回到豆包工作处理。');
    } finally {pending=undefined;}
  }
  async function handle({id,method,params}){
    const {sessionId}=params;
    if(method==='session/cancel'){cancel();return;}
    if(id==null)return;
    if(method==='session/close'){cancel();session=undefined;return answer(id,{});}
    try {
      const [,tag,cloud]=/^dbw-([a-f0-9]{16})-([0-9]+)$/.exec(sessionId);
      if(method==='session/load' || method==='session/prompt'){
        const uid=await accountFor(tag);
        if(!uid)return fail(id,'豆包账号已切换，请使用原账号。');
        if(method==='session/load')return await load(id,params,cloud,uid);
      }
      if(session?.sessionId!==sessionId)return fail(id,'请先加载原会话。');
      if(method==='session/prompt')return await prompt(id,params,cloud);
      if(method==='session/set_model' && session.choices.availableModels.some(m=>m.modelId===params.modelId)){
        session.choices.currentModelId=params.modelId;
        return answer(id,{});
      }
      send({jsonrpc:'2.0',id,error:{code:-32601,message:'豆包历史会话不支持该操作。'}});
    } catch {fail(id,'无法读取原会话，请核对豆包 CLI 登录和会话状态。');}
  }
  return {catalog,handle,cancel};
};
