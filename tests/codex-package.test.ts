import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("Codex package manifests, Skill routing and version stay consistent", async () => {
  const marketplace = JSON.parse(await readFile(join(root, ".agents", "plugins", "marketplace.json"), "utf8"));
  const manifest = JSON.parse(await readFile(join(root, ".codex-plugin", "plugin.json"), "utf8"));
  const skill = await readFile(join(root, "skills", "vibe-coding", "SKILL.md"), "utf8");
  const cli = await readFile(join(root, "runtime", "cli.ts"), "utf8");
  assert.equal(marketplace.name, "vibe-coding-local");
  assert.equal(marketplace.plugins[0].name, "vibe-coding");
  assert.equal(marketplace.plugins[0].source.path, ".");
  assert.equal(manifest.name, "vibe-coding");
  assert.equal(manifest.version, "0.3.0");
  assert.match(skill, /^---\r?\nname: vibe-coding/m);
  assert.match(cli, /const VERSION = "0\.3\.0"/);
  assert.equal(manifest.hooks, undefined);
  assert.ok(!skill.includes(".vibe/v3/"));
  assert.ok(!skill.includes("operationId"));
  assert.ok(!cli.includes("operationId"));
  assert.ok(!skill.includes("<skill-dir>/scripts/vibe.mjs"));
  assert.match(skill, /<plugin-root>\/scripts\/vibe\.mjs/);
});

test("branch root has one self-contained Codex layout", async () => {
  const rootEntries = await readdir(root, { withFileTypes: true });
  const allowed = new Set([".agents", ".codex-plugin", ".git", "dist", "docs", "node_modules", "runtime", "schemas", "scripts", "shared", "skills", "tests"]);
  for (const entry of rootEntries) {
    if (entry.isDirectory()) assert.ok(allowed.has(entry.name), `unexpected root directory: ${entry.name}`);
  }
  const runtimeDirs = (await readdir(join(root, "runtime"), { withFileTypes: true }))
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();
  assert.deepEqual(runtimeDirs, ["core", "workbench"]);
  const distRuntimeDirs = (await readdir(join(root, "dist", "runtime"), { withFileTypes: true }))
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();
  assert.deepEqual(distRuntimeDirs, ["core", "templates", "workbench"]);
});
test("Codex package has one route Skill and domain Skills only", async () => {
  const skill = await readFile(join(root, "skills", "vibe-coding", "SKILL.md"), "utf8");
  assert.match(skill, /Read only one primary domain entry/);
  assert.match(skill, /Do not preload every domain/);
  assert.match(skill, /allow_implicit_invocation: false/);
  assert.match(skill, /Native First/);
  assert.ok(skill.includes("references/workspace-connect/SKILL.md"));
  assert.ok(!skill.includes("preload all methods"));
});

test("Reviewer prompt requires task and evidence digest binding", async () => {
  const prompt = await readFile(join(root, "skills", "vibe-coding", "references", "reviewer", "references", "reviewer-contract.md"), "utf8");
  assert.match(prompt, /reviewedTaskDigest/);
  assert.match(prompt, /reviewedEvidenceDigest/);
  assert.match(prompt, /Do not edit files/);
  assert.match(prompt, /Do not call or delegate to another sub-agent/);
  assert.match(prompt, /exactly one JSON object/);
});

test("compiled installation is self-contained and rooted at the branch root", async (t) => {
  const { cp, mkdtemp, mkdir, readdir, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { execFileSync } = await import("node:child_process");
  const base = await mkdtemp(join(tmpdir(), "vibe-release-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const plugin = join(base, "plugin"), project = join(base, "project");
  await mkdir(plugin, { recursive: true });
  for (const entry of [".codex-plugin", "dist", "scripts", "skills"]) {
    await cp(join(root, entry), join(plugin, entry), { recursive: true });
  }
  await mkdir(project);
  const files = (await readdir(plugin, { recursive: true })).map(path => path.replaceAll("\\", "/"));
  assert.ok(files.includes("dist/runtime/core/policy.js"));
  assert.ok(files.includes("dist/runtime/workbench/file-watcher.js"));
  assert.ok(files.includes("dist/runtime/workbench/daemon.js"));
  assert.ok(files.includes("dist/runtime/workbench/syncd.js"));
  assert.ok(files.includes("dist/runtime/workbench/service.js"));
  assert.ok(files.includes("dist/runtime/workbench/mirror.js"));
  assert.ok(!files.includes("hooks/hooks.json"));
  assert.ok(!files.includes("dist/runtime/workbench/hooks.js"));
  assert.ok(!files.some(path => /(?:^|\/)(?:node_modules|mode\.js|roles\.js|session-memory\.js|review-authorization\.js|memory-policy\.js)(?:\/|$)|\.ts$/i.test(path)));
  const compiledLayout = await readFile(join(plugin, "dist", "shared", "team-contracts", "layout.js"), "utf8");
  const compiledScan = await readFile(join(plugin, "dist", "runtime", "workbench", "scan.js"), "utf8");
  assert.match(compiledLayout, /PROJECT_SKILL_ROOT = "\.agents\/skills"/);
  assert.match(compiledScan, /PROJECT_SKILL_ROOT/);
  for (const path of files.filter(path => /\.(?:m?js)$/.test(path))) {
    const source = await readFile(join(plugin, path), "utf8");
    assert.doesNotMatch(source, /vibe_set_session_mode|vibe_task_control|vibe-v2:session-mode|vibe-reviewer/);
  }
  const script = join(plugin, "scripts", "vibe.mjs"), input = join(base, "input.json");
  const env = { ...process.env, CODEX_HOME: join(base, "home"), NODE_OPTIONS: "" };
  const run = async (group: string, action: string, data: object) => {
    await writeFile(input, JSON.stringify(data));
    return JSON.parse(execFileSync(process.execPath, [script, group, action, "--input", input], { cwd: base, env, encoding: "utf8" }));
  };
  const version = JSON.parse(execFileSync(process.execPath, [script, "--version"], { cwd: base, env, encoding: "utf8" }));
  assert.equal(version.version, "0.3.0");
  const prepared = await run("project", "prepare-init", { workspaceRoot: project });
  const initialized = await run("project", "apply-init", { workspaceRoot: project, previewToken: prepared.previewToken, userApproved: true });
  assert.equal(initialized.created.length, 7);
  let current = await run("task", "start", { workspaceRoot: project, task: { id: "release-smoke", title: "Release smoke", goal: "Check independent JS", policy: "balanced", doneWhen: ["CLI runs"] } });
  const transition = (event: object) => run("task", "transition", { workspaceRoot: project, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event });
  current = await transition({ type: "begin_implementation" });
  current = await transition({ type: "begin_verification", scope: { kind: "files" }, evidence: { paths: ["AGENTS.md"] } });
  current = await transition({ type: "verification_passed", summary: "Fixture inspected", checks: ["fixture readback"] });
  assert.equal(current.task.status, "completed");
  assert.equal((await run("task", "get", { workspaceRoot: project, taskId: current.task.id })).taskDigest, current.taskDigest);
  const status = await run("workbench", "status", { workspaceRoot: project });
  assert.equal(status.ok, true);
  assert.equal(status.bound, false);
});