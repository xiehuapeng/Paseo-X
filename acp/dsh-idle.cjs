// One ACP child per Paseo agent. Release the DSH writer via its own protocol.
module.exports = function idleRelease(write, reply) {
  let seq = 0, timer, supported = false, transition, parked = false, resume;
  const active = new Map(), options = new Map(), waiting = [], internal = new Map();
  function call(method, params) {
    const id = 'paseo-idle-' + (++seq);
    return new Promise(resolve => {
      internal.set(id, resolve);
      write({jsonrpc:'2.0', method, id, params});
    });
  }
  function arm(ms) {
    clearTimeout(timer);
    if (!supported || !resume || active.size || parked || transition) return;
    timer = setTimeout(() => {
      transition = call('session/close', {sessionId:resume.sessionId}).then(result => {
        parked = !result.error;
        transition = null;
        flush();
      });
    }, ms);
    timer.unref();
  }
  function reject(msg) {
    for (const {req,drop} of waiting.splice(0)) {
      drop();
      reply({jsonrpc:'2.0',id:req.id,error:msg.error});
    }
  }
  async function wake() {
    const result = await call('session/resume',resume);
    if (result.error) return reject(result);
    parked = false;
    for (const params of options.values()) {
      const res = await call('session/set_config_option',params);
      if (res.error) {
        await call('session/close',{sessionId:resume.sessionId});
        parked = true;
        return reject(res);
      }
    }
  }
  function flush() {
    if (transition || !waiting.length) return;
    if (parked) {
      if (waiting[0].req.method==='session/close') {
        const {req,drop}=waiting.shift();
        drop();
        reply({jsonrpc:'2.0',id:req.id,result:{}});
        return;
      }
      transition = wake().then(()=>{transition=null; flush();});
      return;
    }
    for (const {req} of waiting.splice(0)) {
      active.set(req.id,req);
      write(req);
    }
  }
  return {
    request(req,drop) {
      if (!['initialize','session/new','session/resume','session/set_config_option',
            'session/prompt','session/close'].includes(req.method)) return false;
      clearTimeout(timer);
      if ((transition || parked) && req.params?.sessionId===resume?.sessionId) {
        waiting.push({req,drop});
        flush();
        return true;
      }
      active.set(req.id,req);
      return false;
    },
    response(msg) {
      if (msg.method) return false;
      const complete=internal.get(msg.id);
      if (complete) {
        internal.delete(msg.id);
        complete(msg);
        return true;
      }
      const req=active.get(msg.id);
      if (!req) return false;
      active.delete(msg.id);
      if (msg.result) {
        if (req.method==='initialize') supported=!!msg.result.agentCapabilities?.sessionCapabilities?.close;
        if (req.method==='session/resume') resume=req.params;
        if (req.method==='session/new') resume={cwd:req.params.cwd,mcpServers:req.params.mcpServers,sessionId:msg.result.sessionId};
        if (req.method==='session/set_config_option') options.set(req.params.configId,req.params);
        if (req.method==='session/close') resume=null;
      }
      arm(req.method==='session/resume' ? 6000 : 60000);
      return false;
    }
  };
};
