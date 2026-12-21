import test from "node:test";
import assert from "node:assert/strict";
import {needsAgy,merge,accepts,selectRows,coordinator} from "../server/quota-merge.ts";

const now=Date.parse("2026-12-17T09:02:00Z");
const old={id:"gemini-weekly",at:Date.parse("2026-12-17T08:38:25Z"),pct:37.7,reset:now+300000,host:"台式机",source:"官方"};
test("单项重置后补查，双机互补后不再查询",()=>{
  const full=["gemini-weekly","gemini-5h","3p-weekly","3p-5h"].map(id=>({...old,id}));
  assert.equal(needsAgy([]),true);
  assert.equal(needsAgy(full),false);
  for(const expired of full){
    const partial=merge([...full,{...expired,at:now,reset:now}],now);
    assert.equal(needsAgy([...partial,{...old,id:"weekly"}]),true);
    assert.equal(needsAgy(merge([...partial,expired],now)),false);
  }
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
