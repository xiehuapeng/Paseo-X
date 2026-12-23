import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareVideo } from "../server/video.ts";

const runtime=join(process.env.LOCALAPPDATA || tmpdir(),"PaseoSetup","Paseo-X","preview-runtime");
const ffmpeg=join(runtime,"python","imageio_ffmpeg","binaries","ffmpeg-win-x86_64-v7.1.exe");
const engine={skip:!existsSync(ffmpeg) && "Windows preview runtime required"};

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"paseo 预览-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const cache=join(dir,"cache");
  mkdirSync(cache);
  return {dir,cache};
}

test("the video worker accepts only supported containers and an installed private runtime",async t=>{
  const {dir,cache}=fixture(t);
  await assert.rejects(prepareVideo(join(dir,"playlist.m3u8"),cache,dir),/视频格式/);
  await assert.rejects(prepareVideo(join(dir,"video.mp4"),cache,dir),/视频预览组件/);
  assert.deepEqual(readdirSync(cache),[]);
});

for (const ext of ["mp4","webm"]) {
  test("produce a seekable preview of a local "+ext+" file and retain the unmodified original",engine,async t=>{
    const {dir,cache}=fixture(t);
    const input=join(dir,"图 1 & 视频."+ext);
    const args=ext==="mp4"
      ? ["-f","lavfi","-i","sine=duration=4:frequency=600","-c:a","aac","-c:v","libx264","-g","24"]
      : ["-c:v","libvpx-vp9","-speed","8"];
    execFileSync(ffmpeg,["-nostdin","-loglevel","error","-f","lavfi","-i","testsrc2=duration=4:size=320x180:rate=12",
      ...args,"-threads","2",input],{windowsHide:true,timeout:20000});
    const original=readFileSync(input);
    const video=await prepareVideo(input,cache,runtime);
    const output=readFileSync(video.path);
    assert.deepEqual(video,{path:join(cache,"preview.mp4"),size:output.length,mime:"video/mp4"});
    assert.deepEqual(readdirSync(cache),["preview.mp4"]);
    assert.deepEqual(readFileSync(input),original);
    assert.ok(output.indexOf("avcC")>0);
    assert.equal(output.includes("mp4a"),ext==="mp4");
    assert.ok(output.indexOf("sidx")>0 && output.indexOf("sidx")<output.indexOf("moof"));
    assert.ok(output.indexOf("moof")!==output.lastIndexOf("moof"));
    execFileSync(ffmpeg,["-nostdin","-loglevel","error","-xerror","-i",video.path,"-f","null","-"],
      {windowsHide:true,timeout:20000});
    assert.deepEqual(await prepareVideo(input,cache,dir),video);
  });
}

test("a playlist renamed to MP4 is rejected without leaving partial files",engine,async t=>{
  const {dir,cache}=fixture(t);
  const input=join(dir,"playlist.mp4");
  writeFileSync(input,"#EXTM3U\n#EXTINF:8,\nother.mp4\n#EXT-X-ENDLIST\n");
  await assert.rejects(prepareVideo(input,cache,runtime),/无法解析/);
  assert.deepEqual(readdirSync(cache),[]);
});
