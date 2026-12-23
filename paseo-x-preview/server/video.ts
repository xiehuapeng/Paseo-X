import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { open, rename, rm, stat } from "node:fs/promises";
import { extname, join } from "node:path";

const formats = new Map([
  [".mp4","mov"], [".m4v","mov"], [".mov","mov"],
  [".webm","matroska"], [".mkv","matroska"], [".avi","avi"],
]);

async function convert(exe:string, source:string, format:string, output:string, copy:boolean) {
  // fd: stays seekable for a trailing moov. FFmpeg cannot open URLs or sibling files.
  const input = await open(source,"r");
  try {
    const child = spawn(exe,[
      "-nostdin","-nostats","-loglevel","error","-filter_threads","1",
      "-protocol_whitelist","fd","-fd","3","-f",format,
      ...(format==="mov" ? ["-enable_drefs","0","-use_absolute_path","0"] : []),
      "-threads","2","-i","fd:","-map","0:V:0","-map","0:a:0?","-map_metadata","-1","-map_chapters","-1",
      ...(copy ? ["-c:v","copy","-tag:v","avc1"] : [
        "-c:v","libx264","-threads:v","2","-preset","veryfast","-crf","23","-maxrate","4M","-bufsize","8M",
        "-vf","scale='min(iw,1280)':'min(ih,1280)':force_original_aspect_ratio=decrease:force_divisible_by=2",
        "-pix_fmt","yuv420p","-fpsmax","30","-bf","0","-force_key_frames","expr:gte(t,n_forced*2)"
      ]),
      "-c:a","aac","-threads:a","1","-ac","2","-ar","48000","-b:a","112k",
      "-movflags","+frag_keyframe+empty_moov+default_base_moof+global_sidx","-f","mp4","-y",output,
    ],{stdio:["ignore","ignore","ignore",input.fd],windowsHide:true,timeout:300_000});
    return await new Promise<boolean>((resolve,reject)=>{
      child.once("error",reject);
      child.once("close",(code,signal)=>signal
        ? reject(Error("视频预览生成中止，请下载原文件"))
        : resolve(code===0));
    });
  } finally { await input.close(); }
}

// Retain existing AVC frames when the codec and keyframe distances suit a mobile decoder.
async function reusable(path:string) {
  const file = await open(path,"r");
  try {
    const {buffer,bytesRead} = await file.read(Buffer.alloc(512*1024),0,512*1024,0);
    const head = buffer.subarray(0,bytesRead);
    const avc=head.indexOf("avcC"), index=head.indexOf("sidx");
    if (avc<0 || ![66,77,100].includes(head[avc+5]) || head[avc+7]>42 || index<0 || index+36>head.length) return false;
    const scale=head.readUInt32BE(index+12);
    const entries=index+(head[index+4]===1 ? 36 : 28);
    const count=head.readUInt16BE(entries-2);
    if (!count || entries+12*count>head.length) return false;
    for (let p=entries;p<entries+12*count;p+=12) {
      if (head.readUInt32BE(p)>6*1024*1024 || head.readUInt32BE(p+4)>8*scale) return false;
    }
    return true;
  } finally { await file.close(); }
}

export async function prepareVideo(source:string,cache:string,runtime:string):Promise<{path:string;mime:string;size:number}> {
  const format=formats.get(extname(source).toLowerCase());
  if (!format) throw Error("不支持此视频格式");
  const path=join(cache,"preview.mp4");
  if (!existsSync(path)) {
    const exe=join(runtime,"python","imageio_ffmpeg","binaries","ffmpeg-win-x86_64-v7.1.exe");
    if (!existsSync(exe)) throw Error("文件所在主机尚未安装视频预览组件");
    const output=join(cache,randomUUID()+".tmp.mp4");
    try {
      const copied=format!=="avi" && await convert(exe,source,format,output,true) && await reusable(output);
      if (!copied && !await convert(exe,source,format,output,false)) throw Error("无法解析此视频，请下载原文件");
      await rename(output,path);
    } finally { await rm(output,{force:true}); }
  }
  return {path,mime:"video/mp4",size:(await stat(path)).size};
}
