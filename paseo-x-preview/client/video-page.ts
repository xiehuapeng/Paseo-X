export const chunkSize = 512 * 1024;

// The only inputs to this sandbox are the selected file's bytes, size and media type.
export const videoDocument = String.raw`
<style>
  *{box-sizing:border-box}
  html,body,video{margin:0;width:100%;height:100%;overflow:hidden;background:#090d13;color:#fff}
  body,button,select{font:500 14px/1.4 system-ui,sans-serif}
  video{object-fit:contain;display:block}
  aside{position:absolute;display:flex;gap:6px;right:10px;top:10px}
  select,button{cursor:pointer;appearance:none;background:#0b1120c9;color:inherit;border:none;border-radius:9px;height:42px;min-width:42px;text-align:center;padding:0 10px;display:grid;place-items:center}
  select{width:68px;text-align-last:center}
  select option{background:#0b1120}
  button:active,select:active{background:#253351}
  #status{position:absolute;inset:0;display:grid;place-items:center;pointer-events:none;background:#090d13}
  #status[hidden]{display:none}
  #status button{pointer-events:auto}
  svg{width:20px;height:20px;stroke:currentColor;stroke-width:1.65;fill:none}
</style>
<video controls controlslist="nodownload nofullscreen noremoteplayback" playsinline disablepictureinpicture disableremoteplayback></video>
<div id="status" role="status">正在缓冲…</div>
<aside>
<select aria-label="播放速度">
<option value="0.5">0.5×</option><option value="0.75">0.75×</option><option selected value="1">1×</option>
<option value="1.25">1.25×</option><option value="1.5">1.5×</option><option value="1.75">1.75×</option><option value="2">2×</option>
</select>
<button aria-label="全屏" id="screen"><svg viewBox="0 0 24 24"><path/></svg></button>
</aside>
<script>
'use strict';
const block = ${chunkSize};
const video = document.querySelector('video');
const statusBox = document.querySelector('#status');
const speed = document.querySelector('select');
const screenButton = document.querySelector('#screen');
const send = (type, fields) => parent.postMessage({type,...fields},'*');
let pending, size, url, failed = false;
function screenState(full) {
  screenButton.setAttribute('aria-label', full ? '退出全屏' : '全屏');
  screenButton.querySelector('path').setAttribute('d',full
    ? 'M9 3v6H3 M15 3v6h6 M9 21v-6H3 M15 21v-6h6'
    : 'M3 9V3h6 M15 3h6v6 M9 21H3v-6 M15 21h6v-6');
}
// Fullscreen uses a new native modal. Preserve the selected position across its mount.
let saved, initialized=false, lastReport=0;
function position() {
  if (!initialized) return saved;
  return {seconds:video.currentTime,rate:video.playbackRate,playing:!video.paused&&!video.ended};
}
video.onloadedmetadata=()=>{
  if (initialized) return;
  if (saved) {
    speed.value=String(saved.rate);
    video.playbackRate=saved.rate;
    video.currentTime=saved.seconds;
    if (saved.playing) video.play().catch(()=>{});
  }
  initialized=true;
};
for (const event of ['play','pause','seeked','ratechange','timeupdate']) {
  video.addEventListener(event,()=>{
    if (!initialized || (event==='timeupdate' && performance.now()-lastReport<950)) return;
    lastReport=performance.now();
    send('position',{position:position()});
  });
}
screenButton.onclick = () => send('fullscreen',{position:position()});
speed.onchange = () => {video.playbackRate = Number(speed.value);};
video.onloadeddata = () => {if(!failed) statusBox.hidden = true;};
window.onpagehide = () => {if (url) URL.revokeObjectURL(url);};
function fail() {
  failed = true;
  video.pause();
  statusBox.hidden = false;
  statusBox.textContent = '视频读取或解码失败，请重新打开或下载原文件';
}
video.onerror = fail;
function read(offset,length) {
  return new Promise((resolve,reject) => {
    pending = {resolve,reject,length};
    send('read',{offset,length});
  });
}

// FFmpeg writes one global sidx per track. The first index describes the byte
// ranges of the interleaved, keyframe-aligned fragments, including audio.
function mediaIndex(head) {
  const view = new DataView(head.buffer);
  const n = p => view.getUint32(p);
  const wide = p => n(p)*4294967296+n(p+4);
  let codec, audio = false, initEnd;
  for (let p=0; p+8<=head.length;) {
    const length=n(p), end=p+length, type=n(p+4);
    if (length<8 || end>head.length) return;
    if (type===0x6d6f6f76) { // moov
      initEnd=end;
      for (let j=p+8;j+8<=end;j++) {
        if (n(j)===0x61766343) codec='avc1.'+((n(j+4)&0xffffff).toString(16).padStart(6,'0'));
        if (n(j)===0x6d703461) audio=true;
      }
    }
    if (type===0x73696478 && codec) { // sidx
      const v1=head[p+8]===1, scale=n(p+16);
      let at=end+(v1?wide(p+28):n(p+24)), pos=p+(v1?40:32);
      const count=view.getUint16(pos-2), segments=[];
      let ticks=0;
      if (!count || !scale || pos+count*12>end) return;
      for (let i=0;i<count;i++,pos+=12) {
        const bytes=n(pos), duration=n(pos+4);
        if (!bytes || !duration || bytes>=0x80000000 || at+bytes>size) return;
        segments.push({at,bytes,start:ticks/scale,end:(ticks+duration)/scale});
        at+=bytes;
        ticks+=duration;
      }
      return {initEnd,segments,duration:ticks/scale,type:'video/mp4; codecs="'+codec+(audio?',mp4a.40.2':'')+'"'};
    }
    p=end;
  }
}

async function stream(head,index,Source) {
  const source=new Source();
  const opened=new Promise(resolve=>source.addEventListener('sourceopen',resolve,{once:true}));
  url=URL.createObjectURL(source);
  video.src=url;
  await opened;
  const buffer=source.addSourceBuffer(index.type);
  function change(action) {
    return new Promise((resolve,reject)=>{
      buffer.onupdateend=resolve;
      buffer.onerror=reject;
      action();
    });
  }
  await change(()=>buffer.appendBuffer(head.subarray(0,index.initEnd)));
  source.duration=index.duration;
  let fetching=false;
  const {segments}=index;
  const appended=new Set();
  async function pump() {
    if (fetching || failed) return;
    fetching=true;
    try {
      while (!failed) {
        const time=video.currentTime, b=buffer.buffered;
        if (b.length && b.start(0)<time-16) {
          await change(()=>buffer.remove(0,time-10));
          for (const s of appended) if (s.start<time-10) appended.delete(s);
        }
        if (b.length && b.end(b.length-1)>time+24) {
          await change(()=>buffer.remove(time+16,index.duration));
          for (const s of appended) if (s.end>time+16) appended.delete(s);
        }
        // Only keep a short window in the WebView, even after long seeks.
        const next=segments.find(s=>s.end>time-0.2 && s.start<time+10 && !appended.has(s));
        if (!next) {
          if (time+10>=index.duration && source.readyState==='open') source.endOfStream();
          break;
        }
        for(let at=next.at;at<next.at+next.bytes;) {
          const end=Math.min(next.at+next.bytes,at+block);
          const part=end<=head.length?head.subarray(at,end):await read(at,end-at);
          await change(()=>buffer.appendBuffer(part));
          at=end;
        }
        appended.add(next);
      }
    } catch { fail(); } finally { fetching=false; }
  }
  video.ontimeupdate=pump;
  video.onseeking=pump;
  video.onwaiting=pump;
  await pump();
}

async function start(mime) {
  const head=await read(0,Math.min(block,size));
  const Source=window.MediaSource || window.ManagedMediaSource;
  const index=mediaIndex(head);
  if (index && Source && Source.isTypeSupported(index.type)) return stream(head,index,Source);
  // WebViews without MediaSource can use a local object URL once all chunks arrive.
  const parts=[new Blob([head])];
  for(let at=head.length; at<size; at+=block) {
    statusBox.textContent='正在加载 '+Math.floor(at/size*100)+'%';
    parts.push(new Blob([await read(at,Math.min(block,size-at))]));
  }
  url=URL.createObjectURL(new Blob(parts,{type:mime}));
  video.src=url;
}

addEventListener('message',event=>{
  if (event.source!==parent || !event.data) return;
  const message=event.data;
  if (message.type==='screen' || message.type==='start') screenState(message.fullscreen);
  if (message.type==='start' && !size) {
    size=message.size;
    saved=message.resume;
    if (!size) return fail();
    start(message.mime).catch(fail);
  }
  if (pending && (message.type==='chunk'||message.type==='failed')) {
    const {resolve,reject,length}=pending;
    pending=null;
    if (message.type==='failed') return reject();
    try {
      const raw=atob(message.data);
      if (raw.length!==length) return reject();
      const bytes=new Uint8Array(length);
      for (let i=0;i<length;i++) bytes[i]=raw.charCodeAt(i);
      resolve(bytes);
    } catch { reject(); }
  }
});
send('ready');
</script>`;
