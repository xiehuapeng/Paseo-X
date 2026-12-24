import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { requestSync } from "../server/sync.ts";
import { syncNow } from "../shared/manage.ts";

function worker(t) {
  const dir=mkdtempSync(join(tmpdir(),"paseo-manual-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const wake=join(dir,"sync-now.json");
  const report=patch=>writeFileSync(join(dir,"status.json"),JSON.stringify({
    watch:true,finished:Date.now()/1000,errors:{},manualSync:null,...patch,
  }));
  const call=async id=>syncNow.output.parse(await requestSync(id,dir,0));
  const read=()=>JSON.parse(readFileSync(wake,"utf8"));
  return {dir,wake,report,call,read};
}

test("manual sync never starts a worker or signals unsupported, stale or disabled hosts",async t=>{
  const {report,call,wake}=worker(t);
  assert.deepEqual(await call(),{state:"unavailable"});
  for(const patch of [{manualSync:undefined},{watch:false},{finished:1}]) {
    report(patch);
    assert.deepEqual(await call(),{state:"unavailable"});
  }
  assert.equal(existsSync(wake),false);
  assert.equal(syncNow.input.safeParse({hostId:"local",requestId:-1}).success,false);
});

test("double tap joins the same cycle, polling is read-only and passive cycles cannot acknowledge",async t=>{
  const {call,report,read,wake}=worker(t);
  report({});
  assert.equal((await call(8)).state,"pending");
  assert.equal(existsSync(wake),false);
  const first=await call();
  assert.equal(first.state,"pending");
  const id=first.requestId;
  assert.deepEqual(read(),{id});
  assert.deepEqual(await call(),first);
  report({manualSync:{id:id-1,ok:true}});
  assert.deepEqual(await call(id),first);
  assert.deepEqual(read(),{id});
  report({manualSync:{id,ok:false}});
  assert.deepEqual(await call(id),{state:"failed"});
  const next=await call();
  assert.ok(next.requestId>id);
  report({manualSync:{id:next.requestId,ok:true}});
  assert.deepEqual(await call(next.requestId),{state:"done"});
  assert.deepEqual(await call(id),{state:"failed"});
  assert.deepEqual(read(),{id:next.requestId});
});

test("the owning host waits for its own receipt and replaces an expired request",async t=>{
  const a=worker(t),b=worker(t);
  a.report({});
  b.report({});
  writeFileSync(a.wake,'{"id":1}');
  const action=requestSync(undefined,a.dir);
  const {id}=a.read();
  assert.ok(id>1);
  assert.equal(existsSync(b.wake),false);
  a.report({manualSync:{id,ok:true}});
  assert.deepEqual(await action,{state:"done"});
});
