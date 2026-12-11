import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { applyProjectInit, prepareProjectInit } from "../runtime/project.ts";
import { getTask, startTask } from "../runtime/task.ts";
import { taskReceiptPath } from "../runtime/task-receipt.ts";
import { createTextFile, sha256 } from "../runtime/paths.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the thin adapter has no operation ledger or independent review store", async () => {
  const files = await readdir(join(root, "runtime"));
  assert.ok(!files.includes("private-state.ts"));
  const cli = await readFile(join(root, "runtime", "cli.ts"), "utf8");
  const task = await readFile(join(root, "runtime", "task.ts"), "utf8");
  assert.ok(!cli.includes("operationId"));
  assert.ok(!task.includes("operations/"));
  assert.ok(!task.includes("reviews/"));
  // The reviewer identity is accepted only to be written into the receipt, never into a Task event.
  assert.ok(!task.includes("reviewerAgentId") || task.includes("receiptReview"));
});

test("Task receipt is one device-private file per Task and the Task has no host-ownership public fields", async (t) => {
  const project = await mkdtemp(join(tmpdir(), "vibe-boundary-"));
  const stateHome = await mkdtemp(join(tmpdir(), "vibe-state-home-"));
  const saved = process.env.VIBE_STATE_HOME;
  process.env.VIBE_STATE_HOME = stateHome;
  t.after(async () => {
    if (saved === undefined) delete process.env.VIBE_STATE_HOME; else process.env.VIBE_STATE_HOME = saved;
    await rm(project, { recursive: true, force: true });
    await rm(stateHome, { recursive: true, force: true });
  });
  const prepared = await prepareProjectInit(project);
  await applyProjectInit({ workspaceRoot: project, previewToken: prepared.previewToken, userApproved: true });
  const started = await startTask({ workspaceRoot: project, task: { id: "vibe-boundary-20261208", title: "Boundary", goal: "Validate storage", doneWhen: ["one check"], policy: "balanced" } });
  // The receipt is keyed by the memory root, outside the memory root and outside the shared asset tree.
  assert.equal(taskReceiptPath(project, started.task.id), join(stateHome, "task-receipts", sha256(project), `${started.task.id}.json`));
  assert.equal(taskReceiptPath(project, started.task.id).startsWith(project + sep), false);
  const receipt = JSON.parse(await readFile(taskReceiptPath(project, started.task.id), "utf8"));
  assert.deepEqual(Object.keys(receipt).sort(), ["memoryRootDigest", "owner", "policy", "taskDigest", "taskId", "version"]);
  assert.equal(receipt.owner, "claude");
  assert.equal(receipt.taskId, started.task.id);
  assert.equal(receipt.taskDigest, started.taskDigest);
  assert.equal(receipt.review, undefined);
  const taskKeys = Object.keys(started.task);
  for (const forbidden of ["reviewerAgentId", "reviewedTaskDigest", "reviewedEvidenceDigest", "owner", "steps", "acceptance"]) {
    assert.ok(!taskKeys.includes(forbidden), `unexpected public Task field: ${forbidden}`);
  }
  // A balanced Task never enters review; the reviewer binding of a strict Task is covered in plugin-review-binding.
  assert.equal((await getTask({ workspaceRoot: project, taskId: started.task.id })).ownership, "claude-owned");
});

test("public asset writes reject BOM and content over 1 MiB before creating a file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vibe-size-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(() => createTextFile(join(root, "bom.md"), "\uFEFFtext"), /BOM/);
  await assert.rejects(() => createTextFile(join(root, "large.md"), "x".repeat(1024 * 1024 + 1)), /1 MiB/);
  assert.deepEqual(await readdir(root), []);
});

test("public asset writes do not follow a symbolic-link parent", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vibe-link-root-"));
  const external = await mkdtemp(join(tmpdir(), "vibe-link-external-"));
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
