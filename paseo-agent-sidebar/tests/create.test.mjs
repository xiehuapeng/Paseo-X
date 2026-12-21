import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { projectLinks } from "../client/project-links.ts";
import { projectLinks as fixtures } from "./links.mjs";
projectLinks.push(...fixtures);

// Load the pure selection functions without booting React Native or connecting to a daemon.
const source = readFileSync(new URL("../client/create.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
});
const api = {};
new Function("exports", "require", outputText)(api, id => id === "./project-links" ? { projectLinks } : {});
const { creationScope, creationLabels, initialDestination, modelChoices } = api;

test("Codex 工作区新建会话保留唯一别名，空项目和多别名按实际目录归类", () => {
  const formal = [{ key: "正式项目" }];
  assert.deepEqual(creationLabels("codex", formal), { nativeProject: "正式项目", codexPlacement: "project" });
  assert.deepEqual(creationLabels("codex", []), { codexPlacement: "project" });
  assert.deepEqual(creationLabels("codex", [...formal, { key: "旧名称" }]), { codexPlacement: "project" });
  assert.deepEqual(creationLabels("codex", [{ key: "随便聊" }]), { nativeProject: "随便聊", codexPlacement: "casual" });
});

test("其他提供方不写 Codex 归类标签", () => {
  for (const provider of ["agydesktop", "dsh", "museai"]) {
    assert.deepEqual(creationLabels(provider, [{ key: "项目" }]), { nativeProject: "项目" });
    assert.equal(creationLabels(provider, []), undefined);
  }
});

function agent(hostId, provider) {
  return { kind: "agent", provider, ref: { hostId, key: hostId + "/" + provider } };
}

test("Agent 总分组覆盖两机时必须选主机，同名会话按主机区分", () => {
  const laptop = { kind: "host", children: [agent("laptop", "codex")] };
  const desktop = { kind: "host", children: [agent("desktop", "codex")] };
  const provider = { kind: "provider", children: [laptop, desktop] };
  const scope = creationScope(provider);
  assert.equal(scope.host, "");
  assert.equal(scope.provider, "codex");
  assert.equal(scope.agents.size, 2);
  assert.equal(creationScope(laptop).host, "laptop");
  assert.equal(initialDestination(laptop, [{ key: "workspace" }], []), "");
});

test("多个 Agent 共用一个工作区时预选该工作区，多目录分组不猜路径", () => {
  const project = { kind: "project", children: [agent("desktop", "dsh"), agent("desktop", "agydesktop")] };
  assert.equal(creationScope(project).provider, "");
  assert.equal(initialDestination(project, [{ key: "main" }], []), "main");
  assert.equal(initialDestination(project, [{ key: "main" }, { key: "branch" }], []), "");
});

test("空项目在本机新建，已存在项目复用唯一工作区", () => {
  const { hostId, projectId, provider } = projectLinks[0];
  const row = { kind: "projectLink", project: { hostId, id: projectId, key: "prj" } };
  assert.equal(creationScope(row).provider, provider);
  assert.equal(creationScope(row).host, hostId);
  assert.equal(initialDestination(row, [], []), "prj");
  const groups = [{ key: "prj", items: [{ key: "w1" }] }];
  assert.equal(initialDestination(row, [], groups), "w1");
  groups[0].items.push({ key: "w2" });
  assert.equal(initialDestination(row, [], groups), "");
});

test("保留 DSH 原始模型 ID，跳过不可选模型；无模型列表时使用服务端默认值", () => {
  const preferred = JSON.stringify(["openai", "gpt-6.2-sol"]);
  const models = [{ id: "legacy", isSelectable: false }, { id: preferred, label: "Sol", isDefault: true },
    { id: "other", label: "Other" }];
  assert.equal(modelChoices({ models }, "legacy").picked, preferred);
  assert.equal(modelChoices({ models }, "other").picked, "other");
  assert.equal(modelChoices({ models }, "").options.length, 2);
  assert.equal(modelChoices({ models: [] }, "other").picked, "default");
});

test("正式项目下的 ＋ 不复用归类会话的旧目录",()=>{
  const linked={...agent("one","codex"),linked:true};
  const node={kind:"project",project:{key:"formal"},children:[linked]};
  assert.equal(creationScope(node).agents.size,0);
  assert.equal(creationScope(node).provider,"codex");
  assert.equal(initialDestination(node,[],[]),"formal");
  assert.equal(initialDestination(node,[],[{key:"formal",items:[{key:"main"}]}]),"main");
  assert.equal(initialDestination(node,[],[{key:"formal",items:[{key:"main"},{key:"branch"}]}]),"");
});
