import test from "node:test";
import assert from "node:assert/strict";
import {due,observation,RefreshGate,merge,accepts,selectRows,coordinator} from "../server/quota-merge.ts";

const now=Date.parse("2026-12-17T09:02:00Z");
const old={id:"gemini-weekly",at:Date.parse("2026-12-17T08:38:25Z"),pct:37.7,reset:now+300000,host:"台式机",source:"官方"};
const min=60000;
test("活动与空闲按官方观测时间，打开面板缩短间隔，手动一分钟内复用",()=>{
  for(const [action,used,delay] of [["auto",true,30],["auto",false,120],["panel",false,15],["agy",false,1]]){
    assert.equal(due(undefined,action,used,now),true);
    const last=observation(now,[]);
    assert.equal(due(last,action,used,now+delay*min-1),false);
    assert.equal(due(last,action,used,now+delay*min),true);
  }
});
test("单项重置后补查一次，缺失或停用的时窗不导致循环查询",()=>{
  const last=observation(now,[now+90*min,now+4*min,NaN]);
  assert.equal(due(last,"auto",false,now+3*min),false);
  assert.equal(due(last,"auto",false,now+4*min),true);
  const fresh=observation(now+4*min,[now+4*min,now+90*min]);
  assert.equal(due(fresh,"auto",false,now+5*min),false);
  assert.equal(due(fresh,"auto",false,now+90*min),true);
});
test("主机正在查官方时复用同一次查询",async()=>{
  const gate=new RefreshGate();
  let count=0;
  const query=async()=>{count++};
  await Promise.all(["auto","agy","panel"].map(action=>gate.run(action,query)));
  assert.equal(count,1);
});
test("失败后自动等待 5/15/30 分钟，手动一分钟后可重试，成功清除失败状态",async()=>{
  const gate=new RefreshGate();
  let clock=now,attempts=0;
  const fail=async()=>{attempts++;throw Error("offline")};
  const run=()=>gate.run("auto",fail,()=>clock);
  await run();
  for(const delay of [5,15,30,30]){
    const n=attempts;
    clock+=delay*min-1;
    await run();
    assert.equal(attempts,n);
    clock++;
    await run();
    assert.equal(attempts,n+1);
  }
  const retry=()=>gate.run("agy",async()=>{},()=>clock);
  clock+=min-1;
  await retry();
  assert.ok(gate.failedAt);
  clock++;
  await retry();
  assert.equal(gate.failedAt,0);
});
const fresh={...old,at:now-85000,pct:36.71,host:"笔记本"};
test("不同顺序收敛到同一读数",()=>{
  assert.deepEqual(merge([old,fresh],now),[fresh]);
  assert.deepEqual(merge([fresh,old],now),[fresh]);
});
test("相同时间按主机稳定选择",()=>{
  const tie={...old,at:fresh.at};
  assert.deepEqual(merge([tie,fresh],now),merge([fresh,tie],now));
});
test("未登录、切换登录分别隔离",()=>{
  assert.equal(accepts("",""),false);
  assert.equal(accepts("a","b"),false);
  const other={...old,id:"weekly",source:"Codex"};
  assert.deepEqual(selectRows([old,other],{agy:false,codex:true}),[other]);
  assert.deepEqual(selectRows([old,other],{agy:true,codex:false}),[old]);
});
test("断网不改变原始时间，过期移除且旧值不能回流",()=>{
  assert.equal(merge([old],now)[0].at,old.at);
  assert.deepEqual(merge([old,{...fresh,reset:now}],now),[]);
  assert.deepEqual(merge([{...old,reset:null}],now+86400000),[]);
});
test("本机新采样只更新命中的时间窗，忽略未来时间",()=>{
  const five={...fresh,id:"gemini-5h",source:"本机采样",pct:76.68};
  assert.deepEqual(merge([fresh,five,{...old,at:now+60000}],now),[fresh,five]);
});
test("自动查询由在线同账号主机中 ID 最小者协调",()=>{
  assert.equal(coordinator("C",["B","A"]),"A");
  assert.equal(coordinator("A",["C","B"]),"A");
  assert.equal(coordinator("B",[]),"B");
});
