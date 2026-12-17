'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const ids = ['gemini-weekly','gemini-5h','3p-weekly','3p-5h'];

function merge(previous, cached, readings, now) {
  const windows = {};
  for (const id of ids) {
    let w = previous?.windows[id];
    const entry = cached?.windows.find(x=>x.id===id);
    if (entry && Number.isFinite(entry.remainingPct) && (!w || Date.parse(cached.fetchedAt)>Date.parse(w.observedAt))) {
      w = {remainingPct:+entry.remainingPct.toFixed(2), resetsAt:entry.resetsAt || null,
           observedAt:cached.fetchedAt, source:'paseo-manual'};
    }
    if (w) windows[id] = {...w, expired:!!w.resetsAt && Date.parse(w.resetsAt)<=Date.parse(now)};
  }
  // The local server exposes a single quota per model without a window name.
  // Only assign it if its reset matches exactly one official window in this family.
  const hits = new Map();
  for (const r of readings) {
    if (!r.reset || !Number.isFinite(r.pct) || r.pct<0 || r.pct>100) continue;
    const same = Object.keys(windows).filter(id=>id.startsWith(r.family+'-') && !windows[id].expired &&
      Date.parse(windows[id].resetsAt)===Date.parse(r.reset));
    if (same.length!==1) continue;
    const [id] = same;
    hits.set(id, Math.min(hits.get(id) ?? 100,r.pct));
  }
  for (const [id,pct] of hits) {
    windows[id] = {...windows[id],remainingPct:+pct.toFixed(2),observedAt:now,source:'local-models'};
  }
  const usable = Object.values(windows).filter(x=>!x.expired);
  return {sampledAt:now, manualFetchedAt:cached?.fetchedAt ?? previous?.manualFetchedAt ?? null,
    officialSnapshotAvailable:!!cached, localModels:readings.length, matched:[...hits.keys()],
    status:!usable.length?'unavailable':hits.size?'local+cache':'cache', windows};
}

function run() {
  const root = path.join(os.homedir(),'.gemini','antigravity');
  const file = path.join(root,'quota-latest.json');
  const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : null;
  const input = JSON.parse(fs.readFileSync(0,'utf8').trim());
  const official = path.join(root,'quota-official.json');
  const cached = fs.existsSync(official) ? JSON.parse(fs.readFileSync(official,'utf8')) : null;
  const accountFile = path.join(process.env.APPDATA,'Antigravity','app_storage.json');
  const login = fs.existsSync(accountFile) && JSON.parse(fs.readFileSync(accountFile,'utf8').replace(/^\uFEFF/,''))['agy.onboarding.lastLoginUsername'];
  const account = login && require('node:crypto').createHash('sha256').update('agy:'+login.trim().toLowerCase()).digest('hex');
  const same = data => account && data?.account===account ? data : null;
  const result = merge(same(prev),same(cached),input.readings,new Date().toISOString());
  result.account=account||null;
  if (process.argv.includes('--check')) {
    console.log(JSON.stringify(result));
    return;
  }
  fs.writeFileSync(file+'.tmp',JSON.stringify(result,null,2)+'\n');
  fs.renameSync(file+'.tmp',file);
  fs.appendFileSync(path.join(root,'quota-history-v2.jsonl'),JSON.stringify(result)+'\n');
  // Legacy CSV has no per-window observation time. Never date cached values as new measurements.
  const row = [input.time,os.hostname(),result.status];
  for (const id of ids.slice(0,3)) {
    const v = result.windows[id];
    row.push(...(result.matched.includes(id)?[v.remainingPct,v.resetsAt]:['','']));
  }
  row.push(input.version);
  fs.appendFileSync(path.join(root,'quota-history.csv'),row.join(',')+'\r\n');
}
module.exports = {merge};
if (require.main===module) run();
