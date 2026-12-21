const test = require('node:test');
const assert = require('node:assert/strict');
const {collect, paste, size} = require('./desktop-paste.cjs');

test('ignore clipboard text and screenshots, avoid duplicate files', () => {
  const doc = {name:'报告.docx'};
  const item = {kind:'file', getAsFile:()=>doc};
  const ordinary = file => !file.name.endsWith('.png');
  assert.deepEqual(collect({files:[doc,{name:'shot.png'}],items:[item]}, ordinary), [doc]);
  assert.deepEqual(collect({items:[{kind:'string'},item]}, ordinary), [doc]);
  assert.deepEqual(collect({files:[]}, ordinary), []);
});

test('upload sequentially at the limit and skip oversized files', async () => {
  const labels = [], warnings = [];
  const files = [{name:'a.pdf',size:52428800},{name:'b.xlsx',size:55000000},{name:'c.pptx',size:4}];
  let active = false;
  await paste(files, f=>({fileName:f.name}), async ([entry])=>{
    assert.equal(active,false);
    active = true;
    await Promise.resolve();
    labels.push(entry.pendingLabel);
    active = false;
  }, msg=>warnings.push(msg), size);
  assert.deepEqual(labels,['1/3 · 50.0 MiB · a.pdf','3/3 · 4 B · c.pptx']);
  assert.match(warnings[0],/b.xlsx.*> 50 MiB/);
});
