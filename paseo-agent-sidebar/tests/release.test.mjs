import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { release } from "../shared/release.ts";
import { releaseOnHost } from "../server/release.ts";

const agentId="00000000-0000-4000-8000-000000000001";
const request={hostId:"test-server",agentId,action:"release"};
const snapshot={id:agentId,provider:"codex",status:"idle",labels:{}};

test("release RPC accepts a single target and a bounded action",()=>{
  assert.deepEqual(release.input.parse(request),request);
  for(const change of [{agentId:"*"},{hostId:""},{action:"terminate"}]) {
    assert.equal(release.input.safeParse({...request,...change}).success,false);
  }
});

test("skip mismatched, archived, child, background and active sessions before invoking Python",async()=>{
  for(const change of [{id:"another"},{provider:"claude"},{archivedAt:"now"},{internal:true},
    {background:true},{labels:{"paseo.parent-agent-id":"parent"}}]) {
    const result=await releaseOnHost(request,{...snapshot,...change},"");
    assert.equal(result.status,"unavailable");
    assert.match(result.reason,/主会话/);
  }
  for(const change of [{status:"running"},{status:"initializing"},{activeTurn:{}},{nextTurnPending:true},
    {pendingPermissions:[{}]},{localWaitingOn:1},{waitingOn:1},{backgroundWork:{count:1}}]) {
    assert.equal((await releaseOnHost(request,{...snapshot,...change},"")).status,"busy");
  }
});

test("worker sees only the selected agent on the local host and can refuse a release after check",async t=>{
  const home=mkdtempSync(join(tmpdir(),"paseo release "));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const dir=join(home,"kit","sync");
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(home,"config.json"),JSON.stringify({plugins:{
    "paseo-agent-sidebar":{path:join(home,"kit","paseo-agent-sidebar")},
  }}));
  const python=execFileSync("python",["-c","import sys; print(sys.executable)"],{encoding:"utf8"}).trim();
  writeFileSync(join(dir,"python-path.txt"),python);
  const worker=join(dir,"release.py");
  writeFileSync(worker,`import os,sys,json,pathlib
home=pathlib.Path(os.environ['PASEO_HOME'])
(home/'args.json').write_text(json.dumps(sys.argv[1:]))
print(json.dumps(dict(owner="paseo",status="ready" if sys.argv[-1]=="check" else "busy")))
`);
  const check=await releaseOnHost({...request,action:"check"},snapshot,home);
  assert.equal(check.status,"ready");
  assert.deepEqual(JSON.parse(readFileSync(join(home,"args.json"))),["--agent",agentId,"--action","check"]);
  assert.equal((await releaseOnHost(request,snapshot,home)).status,"busy");
  assert.deepEqual(JSON.parse(readFileSync(join(home,"args.json"))),["--agent",agentId,"--action","release"]);
  writeFileSync(worker,'raise RuntimeError("private details")');
  const failed=await releaseOnHost(request,snapshot,home);
  assert.equal(failed.status,"unavailable");
  assert.doesNotMatch(JSON.stringify(failed),/private details/);
});
