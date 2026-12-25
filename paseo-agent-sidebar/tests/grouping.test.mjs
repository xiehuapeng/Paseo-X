import { test } from "node:test";
import assert from "node:assert/strict";
import { assignmentGroup, buildTree, modes, nativeProjectGroup, providerGroup } from "../client/grouping.ts";

test("切换执行方保留原分组和实际提供方",()=>{
  const a={provider:"codex",labels:{originAgent:"dsh"}};
  assert.equal(providerGroup(a),"dsh");
  assert.equal(a.provider,"codex");
  assert.equal(providerGroup({provider:"codex",labels:{}}),"codex");
});
import { projectLinks } from "../client/project-links.ts";
import { projectLinks as fixtures } from "./links.mjs";
projectLinks.push(...fixtures);

function ref(kind, hostId, id) {
  return { kind, hostId, id, key: [kind, hostId, id].join("/") };
}
function group(key, items, title = null) { return { key, items, title }; }
const p1 = ref("project", "one", "proj");
const p2 = ref("project", "two", "proj");
const w1 = ref("workspace", "one", "w");
const w2 = ref("workspace", "two", "w");
const loose = ref("workspace", "one", "terminal");
const first = ref("agent", "one", "a");
const second = ref("agent", "two", "a");
const third = ref("agent", "one", "b");
const input = {
  hosts: [{ serverId: "one", label: "笔记本" }, { serverId: "two", label: "台式机" }],
  projects: [group(p1.key, [p1], "开发"), group(p2.key, [p2], "开发")],
  workspaces: [group(p1.key, [w1, loose]), group(p2.key, [w2])],
  agents: [first, second, third],
  byWorkspace: [group(w1.key, [first, third]), group(w2.key, [second])],
  byProvider: [group("codex", [first, second]), group("museai", [third])],
  byNativeProject: [],
};
function leaves(nodes) {
  return nodes.flatMap(node => node.children ? leaves(node.children) : [node.ref]);
}

test("收纳单个 Agent 的项目，不影响其他提供方、同名主机项目或其他空工作区", () => {
  for (const mode of Object.keys(modes)) {
    const part = buildTree({...input,markers:[{kind:"project",id:p1.id,hostId:p1.hostId,provider:"codex",bucket:"hidden"}]},mode);
    assert.deepEqual(leaves(part).map(r=>r.key).sort(),[second,third,loose].map(r=>r.key).sort());
    const all = buildTree({...input,markers:[{kind:"project",id:p1.id,hostId:p1.hostId,bucket:"archive"}]},mode);
    assert.deepEqual(leaves(all),[second]);
    const bin = buildTree({...input,markers:[{kind:"agent",id:second.id,hostId:second.hostId,bucket:"trash"}]},mode);
    assert.deepEqual(leaves(bin).map(r=>r.key).sort(),[first,third,loose].map(r=>r.key).sort());
  }
});

test("项目行传递 Agent，项目视图保持真实项目的全局范围", () => {
  const provider = buildTree(input,"provider");
  assert.equal(provider[0].children[0].children[0].provider, "codex");
  const project = buildTree(input,"project");
  assert.equal(project[0].provider,undefined);
});

test("豆包工作按独立提供方分组，保留新建会话使用的 ID", () => {
  const tree = buildTree({ ...input, byProvider: [group("doubao", [first, second, third])] }, "provider");
  const row = tree.find(node => node.id === "doubao");
  assert.equal(row.label, "豆包工作");
  assert.equal(row.count, 3);
  assert.equal(row.children[0].children[0].provider, "doubao");
});

test("豆包同目录的多个原生分组不暴露整个目录的管理操作", () => {
  const data={...input, byProvider:[group("doubao",[first,third,second])],
    byNativeProject:[group("项目甲",[first]),group("项目乙",[third])]};
  for(const mode of ["host","provider","project"]) {
    const tree=buildTree(data,mode);
    const groups=mode==="project" ? tree : mode==="provider"
      ? tree.find(n=>n.id==="doubao").children.find(n=>n.id==="one").children
      : tree.find(n=>n.id==="one").children.find(n=>n.id==="doubao").children;
    const virtual=groups.filter(n=>n.label.startsWith("项目"));
    assert.equal(virtual.length,2);
    assert.ok(virtual.every(n=>!n.project && !n.targets && n.count===1));
    assert.deepEqual(leaves(virtual),[first,third]);
  }
});

test("各视图保留跨主机同名会话、混用 Agent 的工作区与纯终端，且每项只出现一次", () => {
  for (const mode of Object.keys(modes)) {
    const rows = leaves(buildTree(input, mode));
    assert.deepEqual(rows.map(r => r.key).sort(), [first, second, third, loose].map(r => r.key).sort());
  }
});
test("按 Agent 展开主机和项目，同一工作区内的不同 Agent 独立归组", () => {
  const [codex, muse, other] = buildTree(input, "provider");
  assert.equal(codex.count, 2);
  assert.deepEqual(codex.children.map(node => node.label), ["笔记本", "台式机"]);
  assert.equal(codex.children[1].children[0].project, p2);
  assert.equal(muse.label, "Muse.ai");
  assert.deepEqual(leaves([muse]), [third]);
  assert.equal(other.children[0].ref, loose);
});
test("项目视图分开不同主机的同名项目，主机视图按 Agent → 项目分层", () => {
  const [a, b] = buildTree(input, "project");
  assert.notEqual(a.label, b.label);
  assert.deepEqual(a.children.map(node => node.id), ["codex", "museai"]);
  const [host] = buildTree(input, "host");
  assert.equal(host.children[0].kind, "provider");
  assert.equal(host.children[0].children[0].project, p1);
});
test("单主机去掉重复层级，已移除工作区的会话不再显示", () => {
  const local = { ...input, hosts: input.hosts.slice(0, 1), workspaces: input.workspaces.slice(0, 1) };
  const [firstGroup] = buildTree(local, "provider");
  assert.equal(firstGroup.children[0].kind, "project");
  assert.deepEqual(leaves(buildTree(local, "provider")), [first, third, loose]);
});
test("最近视图保持 SDK 的活动倒序，终端工作区置底，空列表没有空分组", () => {
  assert.deepEqual(leaves(buildTree(input, "recent")), [first, second, third, loose]);
  assert.deepEqual(buildTree({ ...input, workspaces: [] }, "recent"), []);
});
test("本机提供方使用显示名称，桌面反重力与命令行分开", () => {
  const expected = { agydesktop: "反重力", antigravity: "反重力 CLI", dsh: "DeepSeek Harness",
    traecli: "TRAE", museai: "Muse.ai", codex: "Codex", other: "other" };
  for (const [key, name] of Object.entries(expected)) {
    const [node] = buildTree({ ...input, byProvider: [group(key, input.agents)] }, "provider");
    assert.equal(node.label, name);
  }
});

test("按 Agent 的分组顺序固定，项目内和最近视图仍使用 SDK 活动顺序", () => {
  const order = ["codex", "agydesktop", "dsh", "museai", "alpha", "zebra"];
  const rows = order.map(id => ref("agent", "one", id));
  const data = {
    ...input, workspaces: [group(p1.key, [w1])],
    byWorkspace: [group(w1.key, [...rows, first])],
    byProvider: order.map((id, i) => group(id, i ? [rows[i]] : [rows[i], first])),
  };
  for (const agents of [[...rows, first], [first, ...rows.toReversed()]]) {
    const current = { ...data, agents };
    const tree = buildTree(current, "provider");
    assert.deepEqual(tree.map(node => node.id), order);
    assert.deepEqual(leaves([tree[0]]), agents.filter(a => a === first || a === rows[0]));
    assert.deepEqual(leaves(buildTree(current, "recent")), agents);
  }
});

test("同一 Agent 内沿用已注册主机顺序，重命名不改变顺序", () => {
  const labels = ["LAPTOP-EXAMPLE", "DESKTOP-EXAMPLE", "Alpha", "Beta"];
  for (const renamed of [false, true]) {
    const ids = renamed ? ["host-example-0", "host-example-1", "z", "a"] : ["l", "d", "z", "a"];
    const hosts = ids.map((serverId, i) => ({ serverId, label: renamed && i < 2 ? ["Z", "A"][i] : labels[i] }));
    const rows = ids.map(hostId => ref("agent", hostId, "a"));
    const work = ids.map(hostId => ref("workspace", hostId, "w"));
    const data = {
      ...input, hosts, projects: [],
      workspaces: work.map(w => group(w.key, [w])),
      byWorkspace: work.map((w, i) => group(w.key, [rows[i]])),
      byProvider: [group("dsh", rows)],
    };
    for (const agents of [rows, rows.toReversed()]) {
      const [dsh] = buildTree({ ...data, agents }, "provider");
      assert.deepEqual(dsh.children.map(host => host.id), ids);
      assert.deepEqual(leaves([dsh]), rows);
    }
  }
});

test("只读精确大小写的 nativeProject，缺失或空白标签不覆盖工作区归属", () => {
  const labels = Object.freeze({ nativeProject: " 随便聊 ", NativeProject: "错误", note: "保留" });
  assert.equal(nativeProjectGroup({ labels }), "随便聊");
  assert.deepEqual(nativeProjectGroup({ labels: { NativeProject: "其他" } }), []);
  assert.deepEqual(nativeProjectGroup({ labels: { nativeProject: "   " } }), []);
  assert.equal(labels.note, "保留");
});

test("同一台式机的两个 Codex 工作目录合并到随便聊，另一台主机独立，跳转引用保持原值", () => {
  const p3 = ref("project", "two", "other");
  const w3 = ref("workspace", "two", "other");
  const fourth = ref("agent", "two", "c");
  const data = {
    ...input,
    projects: [...input.projects, group(p3.key, [p3], "另一个目录")],
    workspaces: [...input.workspaces, group(p3.key, [w3])],
    agents: [first, second, fourth, third],
    byWorkspace: [...input.byWorkspace, group(w3.key, [fourth])],
    byProvider: [group("codex", [first, second, fourth]), group("museai", [third])],
    byNativeProject: [group("随便聊", [first, second, fourth])],
  };
  const [laptop, desktop, original] = buildTree(data, "project");
  assert.equal(laptop.label, "随便聊 · 笔记本");
  assert.equal(laptop.casual,true);
  assert.equal(laptop.children[0].ref,first);
  assert.equal(laptop.project, p1);
  assert.equal(desktop.label, "随便聊 · 台式机");
  assert.equal(desktop.project, undefined);
  assert.equal(desktop.count, 2);
  assert.equal(original.label, "开发 · 笔记本");
  assert.equal(original.project, p1);
  const byProvider = buildTree(data, "provider")[0].children[1].children;
  const byHost = buildTree(data, "host")[1].children[0].children;
  for (const rows of [byProvider, byHost]) {
    assert.equal(rows.length, 1);
    assert.equal(rows[0].label, "随便聊");
    assert.equal(rows[0].children[0].ref, second);
    assert.equal(rows[0].children[1].ref, fourth);
  }
  assert.deepEqual(leaves(buildTree(data, "recent")), [...data.agents, loose]);
});

test("同一工作区里的反重力与 DSH 按各自标签归为 Conversations 与默认工作区", () => {
  const data = {
    ...input, agents: [first, third], workspaces: [input.workspaces[0]],
    byProvider: [group("agydesktop", [first]), group("dsh", [third])],
    byNativeProject: [group("Conversations", [first]), group("默认工作区", [third])],
  };
  const [agy, dsh] = buildTree(data, "provider");
  assert.equal(agy.children[0].label, "Conversations");
  assert.equal(agy.children[0].project, p1);
  assert.equal(dsh.children[0].label, "默认工作区");
  assert.equal(dsh.children[0].project, p1);
  assert.deepEqual(leaves([agy, dsh]), [first, third]);
});

const desktopHost = projectLinks[0].hostId;
const linked = projectLinks.map(link => ref("project", link.hostId, link.projectId));
const emptyProjects = {
  hosts: [{ serverId: desktopHost, label: "台式机" }],
  projects: linked.map((p, index) => group(p.key, [p], projectLinks[index].name)),
  workspaces: [], agents: [], byWorkspace: [], byProvider: [], byNativeProject: [],
};

test("两个入口只出现于 Agent、主机与项目视图，保持 ProjectRef，零会话不计数", () => {
  const [provider] = buildTree(emptyProjects, "provider");
  const [host] = buildTree(emptyProjects, "host");
  assert.equal(provider.id, "codex");
  assert.equal(provider.count, 0);
  assert.equal(host.id, desktopHost);
  assert.equal(host.count, 0);
  for (const rows of [provider.children, host.children[0].children, buildTree(emptyProjects, "project")]) {
    assert.deepEqual(rows.map(row => row.label), [projectLinks[0].name, projectLinks[1].name]);
    rows.forEach((row, i) => {
      assert.equal(row.kind, "projectLink");
      assert.equal(row.project, linked[i]);
      assert.equal(row.count, 0);
    });
  }
  assert.deepEqual(buildTree(emptyProjects, "recent"), []);
});

test("同名或跨主机同 ID 均不匹配，入口并入现有 Codex 分支且不增加总数", () => {
  const wrongHost = ref("project", "one", linked[0].id);
  const wrongProject = ref("project", desktopHost, "unlisted");
  const data = {
    ...input, hosts: [...input.hosts, ...emptyProjects.hosts],
    projects: [...input.projects, ...emptyProjects.projects,
      group(wrongHost.key, [wrongHost], projectLinks[0].name), group(wrongProject.key, [wrongProject], projectLinks[1].name)],
  };
  const [codex] = buildTree(data, "provider");
  assert.equal(codex.count, 2);
  assert.equal(codex.children.length, 3);
  const linkedHost = codex.children.find(node => node.id === desktopHost);
  assert.equal(linkedHost.label, "台式机");
  assert.equal(linkedHost.count, 0);
  const entries = buildTree(data, "project").filter(node => node.kind === "projectLink");
  assert.deepEqual(entries.map(row => row.label), [projectLinks[0].name+" · 台式机", projectLinks[1].name+" · 台式机"]);
  assert.deepEqual(entries.map(row => row.project), linked);
});

test("真实 Codex 会话取代所属项目入口，不受原生项目别名干扰，其他提供方不替代", () => {
  const ws = ref("workspace", desktopHost, "ws");
  const a = ref("agent", desktopHost, "agent");
  const data = {
    ...emptyProjects, agents: [a], workspaces: [group(linked[0].key, [ws])],
    byWorkspace: [group(ws.key, [a])], byProvider: [group("codex", [a])],
    byNativeProject: [group("项目别名", [a])],
  };
  const [codex] = buildTree(data, "provider");
  assert.equal(codex.count, 1);
  assert.equal(codex.children[0].children[0].ref, a);
  assert.deepEqual(codex.children.map(row => row.label), ["项目别名", projectLinks[1].name]);
  const other = buildTree({ ...data, byProvider: [group("dsh", [a])] }, "provider");
  assert.equal(other[0].id, "codex");
  assert.equal(other[1].id, "dsh");
  assert.equal(other[0].children.length, 2);
});

test("归类只作用于同主机 Codex 随便聊，保留原引用，目标消失时回到随便聊",()=>{
  const dest=ref("project","one","target");
  const other=ref("project","two","target");
  const local=ref("agent","one","formal");
  const data={...input,hosts:input.hosts.map(h=>({...h,status:"online"})),
    projects:[...input.projects,group(other.key,[other],"同名"),group(dest.key,[dest],"本机项目")],
    workspaces:[group(p1.key,[w1]),group(p2.key,[w2]),group(dest.key,[loose])],
    agents:[first,second,local],byWorkspace:[...input.byWorkspace,group(loose.key,[local])],
    byProvider:[group("codex",[first,second,local])],
    byNativeProject:[group("随便聊",[first,second]),group("原生名",[local])],
    byAssignment:[group("target",[first])]};
  const [one,two]=buildTree(data,"provider")[0].children;
  assert.equal(one.children[0].label,"原生名");
  assert.equal(one.children[0].project,dest);
  assert.equal(one.children[0].children[0].linked,true);
  assert.deepEqual(leaves(one.children[0].children),[first,local]);
  assert.equal(one.children[1].casual,true);
  assert.equal(one.children[1].count,0);
  assert.equal(two.children[0].children[0].ref,second);
  const restored=buildTree({...data,projects:data.projects.slice(0,-1)},"project");
  assert.equal(restored[0].casual,true);
  assert.equal(restored[0].children[0].ref,first);
  assert.equal(restored[0].children[0].linked,false);
  const hidden=buildTree({...data,markers:[{kind:"project",hostId:"one",id:"target",bucket:"hidden"}]},"recent");
  assert.deepEqual(leaves(hidden),[second]);
});
test("只在原生仍属于随便聊时使用独立归类，真实项目名相同不会被误认",()=>{
  const a={provider:"codex",labels:{nativeProject:"随便聊"},metadata:{sidebarProjectId:"p"}};
  assert.equal(assignmentGroup(a),"p");
  assert.deepEqual(assignmentGroup({...a,provider:"dsh"}),[]);
  assert.deepEqual(assignmentGroup({...a,labels:{nativeProject:"已转到原生项目"}}),[]);
  const tree=buildTree({...input,byNativeProject:[group("随便聊",[first,third])]},"project");
  assert.equal(tree.filter(n=>n.casual).length,1);
  assert.equal(tree.find(n=>n.children?.[0]?.id==="museai").project,p1);
});
