// Renderer overlay for the pinned Windows x64 build. No clipboard polling or path reads.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const {createHash, randomUUID} = require('node:crypto');
const {Script} = require('node:vm');
const original = 'a9c8c9ca2c9b6ecdfea4326596549dcd89c3a1b13895a61d314f9e46d8889789';
const name = 'index-f2a8ccc8a7d26ad200ae10a32da58571.js';
const hash = data => createHash('sha256').update(data).digest('hex');

function collect(data, ordinary) {
  const files = Array.from(data?.files ?? []);
  if (!files.length) {
    for (const item of Array.from(data?.items ?? [])) {
      if (item.kind !== 'file') continue;
      const file = item.getAsFile?.();
      if (file) files.push(file);
    }
  }
  return files.filter(ordinary);
}

function size(bytes) {
  if (bytes < 1024) return bytes+' B';
  return bytes < 1048576 ? (bytes/1024).toFixed(1)+' KiB' : (bytes/1048576).toFixed(1)+' MiB';
}

async function paste(files, convert, upload, warn, format) {
  const failed = [];
  for (const [index,file] of files.entries()) {
    if (file.size > 52428800) {
      failed.push(file.name+' · '+format(file.size)+' > 50 MiB');
      continue;
    }
    const entry = convert(file);
    entry.pendingLabel = (index+1)+'/'+files.length+' · '+format(file.size)+' · '+file.name;
    await upload([entry]);
  }
  if (failed.length) warn(failed.join('\n'));
}

function transform(source) {
  const replace = (before, after) => {
    if(source.split(before).length!==2) throw Error('Unexpected composer build');
    source=source.replace(before,()=>after.replace(/\r\n/g,'\n'));
  };
  replace('if(!s||c||!b||(0,r(_d[22]).getIsElectron)())return!1;const t=Array.from(e?.files??[]).filter(w)',
    'if(!s||c||!b)return!1;const t=('+collect+')(e,w)');
  replace('Nn(e.map(r(_d[80]).selectedFileFromWebFile))',
    'void ('+paste+')(e,r(_d[80]).selectedFileFromWebFile,Nn,msg=>Be.current(msg),'+size+')');
  replace('pendingFiles:o.map(({id:e,file:t})=>({id:e,fileName:t.fileName}))',
    'pendingFiles:o.map(({id:e,file:t})=>({id:e,fileName:t.pendingLabel??t.fileName}))');
  replace('getFilePillContent)(i.attachment.fileName,u);return',
    'getFilePillContent)(i.attachment.fileName,u);if(Number.isFinite(i.attachment.size))t.subtitle+=" · "+('+size+')(i.attachment.size);return');
  replace('Be.current(e instanceof Error?e.message:Te("composer.errors.uploadFailed"))}finally{Et(',
    'Be.current((t[0]?.file.pendingLabel?t[0].file.fileName+" · ":"")+(e instanceof Error?e.message:Te("composer.errors.uploadFailed")))}finally{Et(');
  new Script(source);
  return Buffer.from(source);
}

function run(action,resources,backup,layer={transform,accepted:[original]}) {
  const file=path.join(resources,'app-dist','_expo','static','js','web',name);
  const suffixes=['.br','.gz',''];
  const read=prefix=>suffixes.map(s=>fs.readFileSync(prefix+s));
  const stored=path.join(backup,name);
  const current=read(file);
  const baseline=fs.existsSync(stored)?read(stored):current;
  const originalHash=hash(baseline[2]);
  if(!layer.accepted.includes(originalHash) || hash(zlib.brotliDecompressSync(baseline[0]))!==originalHash ||
     hash(zlib.gunzipSync(baseline[1]))!==originalHash)throw Error('Unsupported official bundle');
  const patched=layer.transform(baseline[2].toString());
  const digest=hash(patched);
  const state=current=>[zlib.brotliDecompressSync(current[0]),zlib.gunzipSync(current[1]),current[2]].map(hash);
  const active=state(current);
  if(!active.every(x=>x===originalHash||x===digest))throw Error('Other renderer modifications detected');
  if(action==='check')return active.every(x=>x===digest)?'patched':active.every(x=>x===originalHash)?'original':'mixed';
  if(!['install','restore'].includes(action))throw Error('Use check, install or restore');
  if(!fs.existsSync(stored)){
    fs.mkdirSync(backup,{recursive:true});
    suffixes.forEach(s=>fs.copyFileSync(file+s,stored+s,fs.constants.COPYFILE_EXCL));
  }
  const target=action==='install'?[zlib.brotliCompressSync(patched,{params:{[zlib.constants.BROTLI_PARAM_QUALITY]:5}}),zlib.gzipSync(patched),patched]:baseline;
  const write=(suffix,bytes)=>{
    const tmp=file+randomUUID()+'.tmp';
    fs.writeFileSync(tmp,bytes);
    fs.renameSync(tmp,file+suffix);
  };
  const done=[];
  try{
    suffixes.forEach((s,i)=>{write(s,target[i]);done.push(i)});
    if(!state(read(file)).every(h=>h===(action==='install'?digest:originalHash)))throw Error('Verification failed');
  }catch(error){
    for(const i of done)write(suffixes[i],current[i]);
    throw error;
  }
  return action==='install'?'patched':'original';
}
if(require.main===module)console.log(run(...process.argv.slice(2)));
module.exports={name,original,transform,collect,size,paste,run};
