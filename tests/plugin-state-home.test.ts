import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm, symlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stateDir, stateHome } from "../runtime/workbench/device-state.ts";
import { taskReceiptPath } from "../runtime/task-receipt.ts";

async function temp(t: { after: (fn: () => unknown) => unknown }) {
  const dir = await mkdtemp(join(tmpdir(), "vibe-state-home-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("the default state root lives under the Claude Code config directory", async (t) => {
  const configDir = await temp(t);
  assert.equal(stateHome({ CLAUDE_CONFIG_DIR: configDir }), join(await realpath(configDir), "vibe-worklog"));
  assert.equal(stateHome({}), join(await realpath(homedir()), ".claude", "vibe-worklog"));
});

test("VIBE_STATE_HOME overrides the default; no other host's variable is read", async (t) => {
  const base = await temp(t);
  const override = join(base, "elsewhere");
  assert.equal(stateHome({ CLAUDE_CONFIG_DIR: join(base, "config"), VIBE_STATE_HOME: override }), join(await realpath(base), "elsewhere"));
});

test("the state root is canonicalized once, so symlinks never reach a state file", async (t) => {
  const base = await temp(t);
  const target = join(base, "target");
  const link = join(base, "link");
  await mkdir(target);
  await symlink(target, link, "dir");
  const home = stateHome({ VIBE_STATE_HOME: join(link, "state") });
  assert.equal(home, join(await realpath(target), "state"));
});

test("per-project state and task receipts both live under the state root, outside the project", async (t) => {
  const base = await temp(t);
  const project = join(base, "project");
  // The test preload gives this process a private VIBE_STATE_HOME.
  const home = stateHome();
  assert.ok(home.startsWith(await realpath(tmpdir())), "tests never use the real user directory");

  const dir = stateDir(project);
  assert.equal(dir, join(home, "projects", createHash("sha256").update(project).digest("hex").slice(0, 16)));
  const receipt = taskReceiptPath(project, "vibe-demo-1");
  assert.equal(receipt, join(home, "task-receipts", createHash("sha256").update(project).digest("hex"), "vibe-demo-1.json"));
});
