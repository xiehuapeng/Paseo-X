'use strict';
// Opt-in check with a signed-in Windows CLI. Never send a prompt.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {join} = require('node:path');
const {createInterface} = require('node:readline');
const {test} = require('node:test');

test('豆包模型探测使用虚拟会话，连续刷新不新增原生会话', {timeout: 60000}, async t => {
  const bridge = spawn(process.execPath, [join(__dirname, '../acp/bridge.cjs'), 'doubao'], {
    env: {...process.env, NO_BROWSER:'true', PASEO_AGENT_ID:''},
    stdio: ['pipe','pipe','inherit'], windowsHide: true,
  });
  t.after(() => bridge.stdin.end());
  const lines = createInterface({input:bridge.stdout})[Symbol.asyncIterator]();
  let id = 0;
  async function call(method, params) {
    bridge.stdin.write(JSON.stringify({jsonrpc:'2.0', id:++id, method, params})+'\n');
    for (;;) {
      const line = await lines.next();
      assert.ok(!line.done, '豆包 ACP 提前退出');
      const reply = JSON.parse(line.value);
      if (reply.id !== id) continue;
      assert.ok(!reply.error, reply.error?.message);
      return reply.result;
    }
  }
  async function sessions() {
    const {sessions} = await call('session/list', {});
    return sessions.map(s => s.sessionId).sort();
  }
  const info = await call('initialize', {
    protocolVersion:1, clientCapabilities:{}, clientInfo:{name:'paseo', version:'0.22.1'},
  });
  assert.equal(info.protocolVersion, 1);
  const before = await sessions();
  for (let i = 0; i < 2; i++) {
    const {sessionId,models} = await call('session/new', {cwd:process.cwd(), mcpServers:[]});
    assert.equal(sessionId, 'paseo-catalog');
    assert.ok(models.availableModels.some(m => m.modelId === models.currentModelId));
    await call('session/close', {sessionId});
  }
  assert.ok((await sessions()).every(id => before.includes(id)), '探测期间出现新会话');
});
