import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyProjectInit, prepareProjectInit } from "../runtime/codex/project.ts";
import { startTask } from "../runtime/codex/task.ts";
import { taskReceiptPath } from "../runtime/codex/task-receipt.ts";
import { createTextFile } from "../runtime/codex/paths.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the thin adapter has no operation ledger or independent review store", async () => {
  const files = await readdir(join(root, "runtime", "codex"));
  assert.ok(!files.includes("private-state.ts"));
  const cli = await readFile(join(root, "runtime", "codex", "cli.ts"), "utf8");
  const task = await readFile(join(root, "runtime", "codex", "task.ts"), "utf8");
  assert.ok(!cli.includes("operationId"));
  assert.ok(!task.includes("operations/"));
  assert.ok(!task.includes("reviews/"));
  assert.ok(!task.includes("reviewerAgentId") || task.includes("receiptReview"));
});

test("Task receipt is a single file and the Task has no Codex-only public fields", async (t) => {
  const project = await mkdtemp(join(tmpdir(), "vibe-codex-boundary-"));
  const home = await mkdtemp(join(tmpdir(), "vibe-codex-home-"));
  process.env.CODEX_HOME = home;
  t.after(async () => {
    delete process.env.CODEX_HOME;
    await rm(project, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });
  const prepared = await prepareProjectInit(project);
  await applyProjectInit({ workspaceRoot: project, previewToken: prepared.previewToken, userApproved: true });
  const started = await startTask({ workspaceRoot: project, task: { id: "vibe-boundary-20261208", title: "Boundary", goal: "Validate storage", doneWhen: ["one check"], policy: "balanced" } });
  const receipt = JSON.parse(await readFile(taskReceiptPath(project, started.task.id), "utf8"));
  assert.equal(receipt.owner, "codex");
  assert.equal(receipt.taskId, started.task.id);
  assert.equal(receipt.taskDigest, started.taskDigest);
  assert.equal(receipt.review, undefined);
  const taskKeys = Object.keys(started.task);
  for (const forbidden of ["reviewerAgentId", "reviewedTaskDigest", "reviewedEvidenceDigest", "owner", "steps", "acceptance"]) {
    assert.ok(!taskKeys.includes(forbidden), `unexpected public Task field: ${forbidden}`);
  }
});

test("public asset writes reject BOM and content over 1 MiB before creating a file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vibe-codex-size-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(() => createTextFile(join(root, "bom.md"), "\uFEFFtext"), /BOM/);
  await assert.rejects(() => createTextFile(join(root, "large.md"), "x".repeat(1024 * 1024 + 1)), /1 MiB/);
  assert.deepEqual(await readdir(root), []);
});

test("public asset writes do not follow a symbolic-link parent", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vibe-codex-link-root-"));
  const external = await mkdtemp(join(tmpdir(), "vibe-codex-link-external-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(external, { recursive: true, force: true });
  });
  try {
    await symlink(external, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    t.skip(`symbolic links are unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  await assert.rejects(() => createTextFile(join(root, "linked", "asset.md"), "content"), /symbolic-link/i);
  assert.deepEqual(await readdir(external), []);
});
