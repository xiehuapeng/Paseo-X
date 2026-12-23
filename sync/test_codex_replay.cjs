'use strict';
// Match codex_increment's two installations. All history is synthetic.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');

async function main() {
  const server = process.versions.electron
    ? path.join(path.dirname(process.execPath), 'resources/app.asar/node_modules/@getpaseo/server')
    : path.join(process.env.LOCALAPPDATA, 'Programs/Paseo-CLI/node_modules/@getpaseo/server');
  assert.equal(JSON.parse(readFileSync(path.join(server, 'package.json'), 'utf8')).version, '0.22.1');
  const api = part => import(pathToFileURL(path.join(server, 'dist/server/server/agent', part)).href);
  const {threadItemToTimeline} = await api('providers/codex-app-server-agent.js');
  const {planProviderHistory} = await api('timeline/internal/provider-history.js');

  const body = '请核对表格和截图';
  const attachment = [
    'Uploaded file: sample.xlsx', 'Path: C:\\fixture\\sample.xlsx',
    'MIME: application/octet-stream', 'Size: 17 bytes',
  ].join('\n');
  const providerPromptText = body + '\n' + attachment;
  const first = {type:'userMessage', id:'p1', content:[
    {type:'text', text:body},
    {type:'localImage', path:'C:\\fixture\\sample.png'},
    {type:'text', text:attachment},
  ]};
  const reply = {type:'agentMessage', id:'answer1', text:'已核对。', phase:'final_answer'};
  const next = {type:'userMessage', id:'p2', content:[{type:'text', text:'继续'}]};
  const provider = [];
  for (const row of [first, reply, next]) {
    const item = await threadItemToTimeline(row);
    assert.ok(item);
    provider.push({item, provider:'codex'});
  }
  assert.equal(provider[0].item.text, providerPromptText);
  const rows = [{seqStart:1, item:{type:'user_message', text:body}, providerPromptText}];
  const prompts = [{seqStart:1, submitted:true, providerMessageId:first.id}];
  const plan = (text, id) => planProviderHistory({
    rows:[{...rows[0], providerPromptText:text}],
    prompts:[{...prompts[0], providerMessageId:id}],
    provider,
  });
  assert.deepEqual(plan(providerPromptText, first.id), {kind:'append', entries:[provider[2]]});
  const switched = {
    activeSegmentStartSeq:19,
    rows:[{seqStart:1,item:{type:'user_message',text:'old'}},{...rows[0],seqStart:20}],
    prompts:[{seqStart:1,submitted:false,messageId:'prior'},{...prompts[0],seqStart:20}],
    provider,
  };
  assert.deepEqual(planProviderHistory(switched), {kind:'append',entries:[provider[2]]});
  assert.equal(planProviderHistory({...switched,activeSegmentStartSeq:0}).kind,'diverged');
  for (const [text, id] of [
    [body + attachment, first.id],
    [providerPromptText, 'different-id'],
    [providerPromptText.replace('C:\\fixture', 'D:\\fixture'), first.id],
  ]) {
    assert.equal(plan(text, id).kind, 'diverged');
  }
  rows.push({seqStart:2, item:provider[1].item}, {seqStart:3, item:provider[2].item});
  prompts.push({seqStart:3, submitted:false, messageId:next.id});
  assert.deepEqual(planProviderHistory({rows, prompts, provider}), {kind:'unchanged'});
  console.log('Codex replay OK: append 1, unchanged on repeat, diverged on newline, ID or attachment change');
}

main().catch(error => {console.error(error); process.exitCode = 1;});
