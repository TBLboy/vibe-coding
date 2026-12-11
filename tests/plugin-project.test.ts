import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyProjectInit, inspectProject, prepareProjectInit } from "../runtime/project.ts";

test("project init is create-only and produces one .vibe memory root", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vibe-project-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prepared = await prepareProjectInit(root);
  assert.equal(prepared.requiresUserApproval, true);
  assert.ok(prepared.previewToken.length === 64);
  await assert.rejects(() => applyProjectInit({ workspaceRoot: root, previewToken: prepared.previewToken, userApproved: false }), /userApproved/);
  const applied = await applyProjectInit({ workspaceRoot: root, previewToken: prepared.previewToken, userApproved: true });
  assert.ok(applied.created.includes("AGENTS.md"));
  assert.ok(applied.created.includes(".vibe/progress.md"));
  const inspected = await inspectProject(root);
  assert.equal(inspected.memoryRoot, root);
  assert.equal(inspected.memoryExists, true);
  assert.equal(inspected.agentsMd.exists, true);
  await assert.rejects(() => prepareProjectInit(root), /already exists/);
});

test("project init refuses an existing AGENTS.md", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vibe-project-conflict-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "AGENTS.md"), "# user rules\n", "utf8");
  await assert.rejects(() => prepareProjectInit(root), /AGENTS\.md already exists/);
});

test("memory root resolves through a Git worktree common root", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "vibe-worktree-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const main = join(base, "main");
  const worktree = join(base, "worktree");
  await mkdir(main);
  await writeFile(join(main, "README.md"), "fixture\n", "utf8");
  await mkdir(join(main, ".vibe"), { recursive: true });
  const { execFileSync } = await import("node:child_process");
  const git = (args: string[]) => execFileSync("git", ["-C", main, ...args], { encoding: "utf8", windowsHide: true });
  git(["init", "-q"]);
  git(["-c", "user.name=test", "-c", "user.email=test@example.com", "add", "README.md"]);
  git(["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "init"]);
  git(["worktree", "add", "-q", worktree, "-b", "probe"]);
  const inspected = await inspectProject(worktree);
  assert.equal(inspected.memoryRoot, main);
  assert.equal(inspected.memoryRootSource, "git-common-root");
  assert.equal(inspected.commonRoot, main, "the Git common root is reported once, as a top-level field");
  assert.equal(inspected.git.commonRoot, inspected.commonRoot);
  assert.equal(inspected.git.isWorktree, true);
});

test("an empty .vibe directory is a memory root; CLI commands treat the directory as an initialized project", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vibe-empty-memory-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, ".vibe"), { recursive: true });
  const inspected = await inspectProject(root);
  assert.equal(inspected.memoryExists, true);
  assert.equal(inspected.memoryRoot, root);
  assert.equal(inspected.memoryRootSource, "workspace");
  assert.deepEqual(inspected.warnings, []);
});

test("project inspect reports no common root outside a Git repository", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vibe-no-repo-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inspected = await inspectProject(root);
  assert.equal(inspected.commonRoot, null);
  assert.equal(inspected.git.commonRoot, null);
  assert.equal(inspected.git.isRepo, false);
  assert.equal(inspected.memoryExists, false, "an empty directory is a fresh project, not a memory root");
});

test("memory root resolves from a nested directory to the nearest .vibe", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vibe-nested-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nested = join(root, "src", "feature");
  await mkdir(join(root, ".vibe"), { recursive: true });
  await mkdir(nested, { recursive: true });
  await writeFile(join(root, ".vibe", "progress.md"), "# progress\n", "utf8");
  const inspected = await inspectProject(nested);
  assert.equal(inspected.memoryRoot, root);
  assert.equal(inspected.memoryRootSource, "ancestor");
  assert.equal(inspected.commonRoot, null, "a plain directory tree has no Git common root");
});

test(".vibe symbolic links are rejected instead of followed", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vibe-symlink-"));
  const external = await mkdtemp(join(tmpdir(), "vibe-external-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(external, { recursive: true, force: true });
  });
  try {
    await symlink(external, join(root, ".vibe"), process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    t.skip(`symbolic links are unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  await assert.rejects(() => inspectProject(root), /symbolic link/i);
});

test("a worktree rejects a symbolic link at the Git common root memory path", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "vibe-worktree-link-"));
  const external = await mkdtemp(join(tmpdir(), "vibe-worktree-external-"));
  t.after(async () => {
    await rm(base, { recursive: true, force: true });
    await rm(external, { recursive: true, force: true });
  });
  const main = join(base, "main");
  const worktree = join(base, "worktree");
  await mkdir(main);
  await writeFile(join(main, "README.md"), "fixture\n", "utf8");
  const { execFileSync } = await import("node:child_process");
  const git = (args: string[]) => execFileSync("git", ["-C", main, ...args], { encoding: "utf8", windowsHide: true });
  git(["init", "-q"]);
  git(["-c", "user.name=test", "-c", "user.email=test@example.com", "add", "README.md"]);
  git(["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "init"]);
  try {
    await symlink(external, join(main, ".vibe"), process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    t.skip(`symbolic links are unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  git(["worktree", "add", "-q", worktree, "-b", "probe-link"]);
  await assert.rejects(() => inspectProject(worktree), /symbolic link/i);
});
