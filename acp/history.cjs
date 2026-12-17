'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { zstdDecompressSync } = require('node:zlib');

const rootId = /^session-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

function desktopIndex(home) {
  const filename = path.join(home, 'storages', 'workspace.json');
  const { global, tables } = JSON.parse(fs.readFileSync(filename, 'utf8'));
  const archived = new Set(global.archivedSessionIds);
  const active = new Map();
  for (const key of global.workspaceIds) {
    const { path: cwd, sessionIds } = tables.workspaces[key];
    if (!path.isAbsolute(cwd) || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const id of sessionIds) {
      if (rootId.test(id) && !archived.has(id)) active.set(id, cwd);
    }
  }
  return active;
}

function messages(home, id, cwd) {
  const base = fs.realpathSync.native(path.join(home, 'sessions'));
  const files = fs.readdirSync(base, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => path.join(base, entry.name, id, 'session.v4.jsonl.zstd'))
    .filter(file => fs.existsSync(file));
  if (files.length !== 1 || fs.realpathSync.native(files[0]) !== files[0]) return [];
  const raw = zstdDecompressSync(fs.readFileSync(files[0])).toString('utf8');
  const lines = raw.trimEnd().split('\n');
  const header = JSON.parse(lines[0]);
  if (header.type !== 'session' || header.version !== 4 || header.id !== id ||
      header.origin === 'subagent' || header.cwd !== cwd) return [];

  const history = [];
  for (let i = 1; i < lines.length; i++) {
    const { type, data } = JSON.parse(lines[i]);
    // DSH also stores runtime context and tool notifications as user/message.
    let message;
    if (type === 'user/message' && data.role === 'user' && data.source?.kind === 'user') {
      message = data;
    } else if (type === 'assistant/message' && data.message.role === 'assistant' &&
               data.message.source?.kind === 'model') {
      message = data.message;
    } else continue;
    const text = message.content.filter(part => part.type === 'text' && typeof part.text === 'string')
      .map(part => part.text).join('');
    if (text.trim()) history.push({ role: message.role, text });
  }
  return history.some(entry => entry.role === 'user') ? history : [];
}

function listVisibleIds(home) {
  try {
    return [...desktopIndex(home)].filter(([id, cwd]) => messages(home, id, cwd).length).map(([id]) => id);
  } catch {
    // JSON parse errors can contain private snippets.
    throw new Error('DSH desktop index unavailable');
  }
}

function readHistory(home, sessionId) {
  try {
    const cwd = desktopIndex(home).get(sessionId);
    if (cwd) {
      const history = messages(home, sessionId, cwd);
      if (history.length) return history;
    }
  } catch {
    // Never propagate source paths or fragments from a failed decode.
  }
  throw new Error('DSH history unavailable');
}

module.exports = { listVisibleIds, readHistory };
