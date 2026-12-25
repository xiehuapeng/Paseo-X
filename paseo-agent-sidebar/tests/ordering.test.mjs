import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTree } from "../client/grouping.ts";
import { move, orderTree } from "../client/ordering.ts";
import { projectLinks } from "../client/project-links.ts";
import { projectLinks as fixtures } from "./links.mjs";

projectLinks.push(...fixtures);
const ref = (kind,hostId,id) => ({kind,hostId,id,key:[kind,hostId,id].join("/")});
const group = (key,items) => ({key,items,title:null});
const keys = nodes => nodes.flatMap(n=>"children" in n ? [n.key,...keys(n.children)] : [n.key]);
const leaves = nodes => nodes.flatMap(n=>"children" in n ? leaves(n.children) : [n.key]);
const a=ref("agent","one","a"), b=ref("agent","one","b"), c=ref("agent","one","c");
const d=ref("agent","two","a"), e=ref("agent","one","e"), f=ref("agent","one","f");
const p=ref("project","one","p"), q=ref("project","one","q"), r=ref("project","two","p");
const w=ref("workspace","one","w"), x=ref("workspace","one","x"), y=ref("workspace","two","w");
const loose=ref("workspace","one","loose");
const input={
  hosts:[{serverId:"one",label:"本机"},{serverId:"two",label:"远端"}],
  projects:[p,q,r].map(project=>group(project.key,[project])),
  workspaces:[group(p.key,[w,loose]),group(q.key,[x]),group(r.key,[y])],
  byWorkspace:[group(w.key,[a,b,e,f]),group(x.key,[c]),group(y.key,[d])],
  byProvider:[group("codex",[a,b,c,d,e]),group("dsh",[f])],
  byNativeProject:[],
};
const tree=(mode,agents,extra={})=>buildTree({...input,agents,...extra},mode);

for (const mode of ["provider","host","project","recent"]) {
  test(mode+" 固定完整树，忽略后续活跃时间变化，恢复时沿用已有位置",()=>{
    const initial=tree(mode,[a,f,c,d,b]);
    const first=orderTree(initial,mode,{});
    assert.deepEqual(first.tree,initial);
    assert.equal(first.positions.has(loose.key),false);
    const reversed=tree(mode,[d,b,c,f,a]);
    const again=orderTree(reversed,mode,first.groups);
    assert.deepEqual(keys(again.tree),keys(first.tree));
    assert.equal(again.groups,first.groups);
    const saved=move(first.groups,first.positions.get(b.key),first.positions.get(a.key),false);
    const offline=orderTree(tree(mode,[c,e,a]),mode,saved);
    const restored=orderTree(tree(mode,[e,c,a,b,d,f]),mode,JSON.parse(JSON.stringify(offline.groups)));
    const ordered=leaves(restored.tree);
    assert.ok(ordered.indexOf(b.key)<ordered.indexOf(a.key));
    assert.ok(ordered.indexOf(a.key)<ordered.indexOf(e.key));
    assert.equal(ordered.at(-1),loose.key);
    assert.equal(new Set(ordered).size,7);
    assert.deepEqual(leaves(initial),leaves(first.tree));
    assert.deepEqual(reversed,tree(mode,[d,b,c,f,a]));
  });
}

test("多主机切换保留项目和会话顺序，拖动不能改变所属主机或项目",()=>{
  const extra={workspaces:input.workspaces.slice(0,2),byNativeProject:[group("别名",[a,b])]};
  const single=orderTree(tree("provider",[a,b,c],extra),"provider",{});
  const [first,second]=single.tree[0].children;
  const from=single.positions.get(first.key), to=single.positions.get(second.key);
  const saved=move(single.groups,from,to,true);
  const multi=orderTree(tree("provider",[a,b,d,c],{byNativeProject:extra.byNativeProject}),"provider",saved);
  const [local,peer]=multi.tree[0].children;
  assert.deepEqual(multi.positions.get(local.children[1].key),from);
  assert.deepEqual(multi.positions.get(a.key),single.positions.get(a.key));
  assert.equal(move(multi.groups,from,multi.positions.get(peer.children[0].key),false),multi.groups);
  assert.equal(move(multi.groups,multi.positions.get(a.key),multi.positions.get(c.key),false),multi.groups);
  assert.equal(move(multi.groups,multi.positions.get(a.key),from,true),multi.groups);
  assert.deepEqual(leaves(local.children),[c.key,a.key,b.key]);
});

test("项目视图可跨主机调整根项目，其他视图互不影响",()=>{
  const source=tree("project",[a,d,c]);
  const one=orderTree(source,"project",{});
  const [local,peer]=one.tree;
  const saved=move(one.groups,one.positions.get(peer.key),one.positions.get(local.key),false);
  const two=orderTree(tree("provider",[a,c,d]),"provider",saved);
  assert.deepEqual(leaves(two.tree),[a.key,c.key,d.key,loose.key]);
  assert.deepEqual(leaves(orderTree(source,"project",two.groups).tree),[d.key,a.key,c.key,loose.key]);
});

test("空项目变成带别名的实体后沿用位置，同目录的其他别名保持独立",()=>{
  const host=fixtures[0].hostId;
  const projects=fixtures.map(link=>ref("project",host,link.projectId));
  const ws=ref("workspace",host,"test"), agents=["a","b"].map(id=>ref("agent",host,id));
  const data={...input,hosts:[{serverId:host,label:"本机"}],
    projects:projects.map(project=>group(project.key,[project])),workspaces:[],agents:[],
    byProvider:[group("codex",agents)],byWorkspace:[group(ws.key,agents)],
    byNativeProject:[group("原生甲",[agents[0]]),group("原生乙",[agents[1]])]};
  const initial=orderTree(buildTree(data,"project"),"project",{});
  const active={...data,workspaces:[group(projects[0].key,[ws])],agents};
  const activeA=orderTree(buildTree({...active,agents:[agents[0]]},"project"),"project",initial.groups);
  const reversed=buildTree({...active,agents:agents.toReversed()},"project");
  const first=orderTree(reversed,"project",activeA.groups);
  assert.deepEqual(first.tree.map(n=>n.label),["原生甲",fixtures[1].name,"原生乙"]);
  const left=first.positions.get(first.tree[0].key), right=first.positions.get(first.tree[2].key);
  assert.notDeepEqual(left,right);
  const reordered=orderTree(reversed,"project",move(first.groups,right,left,false));
  assert.deepEqual(reordered.tree.map(n=>n.label),["原生乙","原生甲",fixtures[1].name]);
});

test("无效、原地及相邻不变操作复用原引用，其他组不变",()=>{
  const groups={one:["a","b","c"],two:["d"]};
  const pos=id=>({scope:"one",id});
  for (const [left,right,after] of [["a","b",false],["b","a",true],["a","a",true],["x","b",true],["a","x",true]]) {
    assert.equal(move(groups,pos(left),pos(right),after),groups);
  }
  const next=move(groups,pos("a"),pos("c"),true);
  assert.deepEqual(next.one,["b","c","a"]);
  assert.equal(next.two,groups.two);
  assert.deepEqual(groups.one,["a","b","c"]);
});
