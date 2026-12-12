import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_TYPE, getTemplate, listTypes } from "../server/templates/registry.ts";
import { validateWorkspacePath } from "../server/domain/paths.ts";

test("engineering-dev is the default and only registered type", () => {
  assert.equal(DEFAULT_TYPE, "engineering-dev");
  assert.deepEqual(listTypes(), ["engineering-dev"]);
  assert.equal(getTemplate("nope"), undefined);
  assert.equal(getTemplate("__proto__"), undefined);
});

test("engineering-dev template creates exactly the R1 file set", () => {
  const pack = getTemplate("engineering-dev");
  assert.ok(pack);
  assert.equal(pack.version, 7);
  assert.deepEqual(pack.files.map((f) => f.path).sort(), [
    ".vibe/docs/.gitkeep",
    ".vibe/framework/defects.md",
    ".vibe/lessons/README.md",
    ".vibe/progress.md",
    ".vibe/requirements/README.md",
    ".vibe/tasks/.gitkeep",
    "AGENTS.md",
  ]);
  for (const f of pack.files) {
    assert.equal(validateWorkspacePath(f.path).ok, true, f.path);
    assert.equal(f.content.includes("\r"), false, `CR in ${f.path}`);
  }
  assert.equal(pack.files.some((f) => f.path.startsWith(".vibe/sessions/")), false);
});

test("AGENTS.md carries one managed rules block and an empty project section", () => {
  const agents = getTemplate("engineering-dev")!.files.find((f) => f.path === "AGENTS.md")!.content;
  assert.equal(agents.split("<!-- VIBE-PROJECT-GENERAL:BEGIN -->").length, 2);
  assert.equal(agents.split("<!-- VIBE-PROJECT-GENERAL:END -->").length, 2);
  assert.ok(agents.includes("八荣八耻"));
  assert.ok(agents.includes("依赖变更与环境可复现"));
  assert.ok(agents.indexOf("## 项目级规则") > agents.indexOf("VIBE-PROJECT-GENERAL:END"));
  assert.ok(!agents.includes("workspace_"), "no sync instructions in AGENTS.md");
});


test("template keeps only global baseline rules and preserves the empty project state", () => {
  const files = new Map(getTemplate("engineering-dev")!.files.map(f => [f.path, f.content]));
  const agents = files.get("AGENTS.md")!;
  assert.match(agents, /简单修改不做无关检索/);
  assert.match(agents, /遵循项目现有代码架构与约定/);
  assert.match(agents, /没有验证证据不声称完成/);
  assert.match(agents, /依赖变更与环境可复现/);
  assert.doesNotMatch(agents, /团队协作仓库/);
  assert.doesNotMatch(agents, /框架缺陷自动记录/);
  assert.doesNotMatch(agents, /一个项目只能存在一个 `\.vibe\//);
  assert.doesNotMatch(agents, /国内镜像源/);
  assert.doesNotMatch(agents, /会话工作记忆与项目进展/);
  assert.doesNotMatch(agents, /资源自足/);
  assert.doesNotMatch(agents, /日志三性/);
  assert.match(files.get(".vibe/progress.md")!, /Maintain current facts, not an append-only diary/);
  assert.match(files.get(".vibe/progress.md")!, /Not yet established/);
  assert.match(files.get(".vibe/lessons/README.md")!, /先查索引再写/);
  assert.equal(files.get(".vibe/tasks/.gitkeep"), "");
});
