'use strict';
const {readFileSync} = require('node:fs');
const {zstdDecompressSync} = require('node:zlib');

function read(file) {
  const lines = zstdDecompressSync(readFileSync(file)).toString('utf8').trimEnd().split('\n');
  const header = JSON.parse(lines[0]);
  if (header.type !== 'session' || header.version !== 4 || !Number.isFinite(header.createdAt)
      || header.origin || header.delegationDepth || header.parentId) return null;

  const users = [];
  let title = '', ready = false, desktop = false;
  for (let i = 1; i < lines.length; i++) {
    const {type, data} = JSON.parse(lines[i]);
    if (type === 'session/title') title = data.title.trim();
    if (type === 'turn/end') ready = true;
    if (type === 'turn/start' || (type === 'agent/inbox/spliced' && data.inserted?.length))
      ready = false;
    if (type !== 'user/message' || data.role !== 'user' || data.source?.kind !== 'user') continue;
    ready = false;
    // ACP/CLI probes have no desktop RPC receipt. Later ACP turns on a desktop
    // chat are retained for comparison. Test titles/prompts are filtered by the caller.
    const text = data.content.filter(p => p.type === 'text' && typeof p.text === 'string')
      .map(p => p.text).join('');
    if (!text.trim()) continue;
    if (!users.length) desktop = !!data.source.rpcId;
    users.push(text);
  }
  if (!desktop || !users.length) return null;
  return {id: header.id, cwd: header.cwd, created: header.createdAt / 1000, title, users, ready};
}

const files = JSON.parse(readFileSync(0, 'utf8'));
const rows = files.map(file => {
  // A live append can leave the last compressed frame incomplete until the next scan.
  try { return read(file); } catch { return null; }
});
process.stdout.write(JSON.stringify(rows));
