import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { applyProjectInit, prepareProjectInit } from "../runtime/project.ts";
import { getTask, startTask, transitionTaskCli } from "../runtime/task.ts";
import { readTaskReceipt } from "../runtime/task-receipt.ts";
import { createTask } from "../runtime/core/task-machine.ts";
import { jsonText } from "../runtime/paths.ts";

async function setupProject(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "vibe-task-"));
  const stateHome = await mkdtemp(join(tmpdir(), "vibe-state-home-"));
  const saved = process.env.VIBE_STATE_HOME;
  process.env.VIBE_STATE_HOME = stateHome;
  t.after(async () => {
    if (saved === undefined) delete process.env.VIBE_STATE_HOME; else process.env.VIBE_STATE_HOME = saved;
    await rm(root, { recursive: true, force: true });
    await rm(stateHome, { recursive: true, force: true });
  });
  const prepared = await prepareProjectInit(root);
  await applyProjectInit({ workspaceRoot: root, previewToken: prepared.previewToken, userApproved: true });
  return root;
}

async function start(root: string, id: string, policy: "fast" | "balanced" | "strict" = "balanced") {
  return startTask({
    workspaceRoot: root,
    task: { id, title: `Task ${id}`, goal: "Exercise the core lifecycle", doneWhen: ["observable completion"], policy, engineeringRisk: "standard" },
  });
}

test("balanced Task completes after implementation and verification", async (t) => {
  const root = await setupProject(t);
  let current = await start(root, "vibe-balanced-20261208");
  current = await transitionTaskCli({ workspaceRoot: root, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event: { type: "begin_implementation" } });
  current = await transitionTaskCli({ workspaceRoot: root, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event: { type: "begin_verification", scope: { kind: "files" }, evidence: { paths: ["AGENTS.md"] } } });
  await assert.rejects(
    () => transitionTaskCli({ workspaceRoot: root, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event: { type: "verification_passed", status: "failed", summary: "Invalid status", checks: ["bad fixture"] } }),
    /status must be passed or not_applicable/i,
  );
  current = await transitionTaskCli({
    workspaceRoot: root,
    taskId: current.task.id,
    expectedTaskDigest: current.taskDigest,
    event: { type: "verification_passed", summary: "Targeted checks passed", checks: ["lifecycle smoke"] },
  });
  assert.equal(current.task.status, "completed");
  assert.equal(current.task.phase, "complete");
  const fetched = await getTask({ workspaceRoot: root, taskId: current.task.id });
  assert.equal(fetched.ownership, "claude-owned");
  assert.equal(fetched.writable, true);
});

test("generated Task IDs use the documented timestamp form", async (t) => {
  const root = await setupProject(t);
  const current = await startTask({
    workspaceRoot: root,
    task: { title: "Generated ID", goal: "Use the documented ID form", policy: "balanced" },
  });
  assert.match(current.task.id, /^vibe-generated-id-\d{8}-\d{6}$/);
});

test("a Task start receipt failure rolls back the new Task file", async (t) => {
  const root = await setupProject(t);
  const stateHomeFile = join(root, "not-a-state-home");
  await writeFile(stateHomeFile, "file blocks receipt directory\n", "utf8");
  process.env.VIBE_STATE_HOME = stateHomeFile;
  await assert.rejects(
    () => start(root, "vibe-receipt-failure-20261208"),
    (error: unknown) => error instanceof Error && /did not complete/i.test(error.message),
  );
  await assert.rejects(() => getTask({ workspaceRoot: root, taskId: "vibe-receipt-failure-20261208" }), /not found/i);
});

test("an external Task is readable but cannot be transitioned without a Claude Code ownership receipt", async (t) => {
  const root = await setupProject(t);
  const external = createTask({ id: "vibe-external-20261208", title: "External", goal: "Stay read-only", doneWhen: ["one check"], policy: "balanced" });
  const taskFile = join(root, ".vibe", "tasks", `${external.id}.json`);
  await writeFile(taskFile, jsonText(external), "utf8");
  const fetched = await getTask({ workspaceRoot: root, taskId: external.id });
  assert.equal(fetched.ownership, "external");
  assert.equal(fetched.writable, false);
  await assert.rejects(
    () => transitionTaskCli({ workspaceRoot: root, taskId: external.id, expectedTaskDigest: fetched.taskDigest, event: { type: "begin_implementation" } }),
    /This Task has no Claude Code ownership receipt/,
  );
  assert.equal(await readTaskReceipt(root, external.id), null, "an external Task has no device-private receipt");
});

test("verification_failed, block, resume and not_applicable are preserved", async (t) => {
  const root = await setupProject(t);
  let current = await start(root, "vibe-recovery-20261208");
  current = await transitionTaskCli({ workspaceRoot: root, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event: { type: "begin_implementation" } });
  current = await transitionTaskCli({ workspaceRoot: root, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event: { type: "begin_verification", scope: { kind: "files" }, evidence: { paths: ["AGENTS.md"] } } });
  current = await transitionTaskCli({
    workspaceRoot: root,
    taskId: current.task.id,
    expectedTaskDigest: current.taskDigest,
    event: { type: "verification_failed", summary: "First check failed", checks: ["failure fixture"] },
  });
  assert.equal(current.task.phase, "implement");
  assert.equal(current.task.verification.status, "failed");
  current = await transitionTaskCli({
    workspaceRoot: root,
    taskId: current.task.id,
    expectedTaskDigest: current.taskDigest,
    event: { type: "block", reason: "Need a user decision" },
  });
  assert.equal(current.task.status, "blocked");
  current = await transitionTaskCli({
    workspaceRoot: root,
    taskId: current.task.id,
    expectedTaskDigest: current.taskDigest,
    event: { type: "resume", nextAction: "Continue after the answer" },
  });
  assert.equal(current.task.status, "active");
  current = await transitionTaskCli({ workspaceRoot: root, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event: { type: "begin_verification", scope: { kind: "files" }, evidence: { paths: ["AGENTS.md"] } } });
  current = await transitionTaskCli({
    workspaceRoot: root,
    taskId: current.task.id,
    expectedTaskDigest: current.taskDigest,
    event: { type: "verification_passed", status: "not_applicable", summary: "No artifact check applies", checks: ["scope reviewed"], notApplicableReason: "The Task changes only an external decision record." },
  });
  assert.equal(current.task.verification.status, "not_applicable");
  assert.equal(current.task.status, "completed");
});

test("stale expectedTaskDigest is rejected instead of silently overwriting", async (t) => {
  const root = await setupProject(t);
  const started = await start(root, "vibe-stale-20261208");
  await transitionTaskCli({ workspaceRoot: root, taskId: started.task.id, expectedTaskDigest: started.taskDigest, event: { type: "begin_implementation" } });
  await assert.rejects(
    () => transitionTaskCli({ workspaceRoot: root, taskId: started.task.id, expectedTaskDigest: started.taskDigest, event: { type: "begin_verification" } }),
    (error: unknown) => error instanceof Error && /changed since it was read/.test(error.message),
  );
});

test("a second CLI process can recover the Task by reading it again", async (t) => {
  const root = await setupProject(t);
  const started = await start(root, "vibe-cross-session-20261208");
  const input = join(root, "get-input.json");
  await writeFile(input, JSON.stringify({ workspaceRoot: root, taskId: started.task.id }), "utf8");
  const script = fileURLToPath(new URL("../scripts/vibe.mjs", import.meta.url));
  const output = execFileSync(process.execPath, [script, "task", "get", "--input", input], {
    encoding: "utf8",
    env: { ...process.env, VIBE_STATE_HOME: process.env.VIBE_STATE_HOME },
    windowsHide: true,
  });
  const result = JSON.parse(output);
  assert.equal(result.ok, true);
  assert.equal(result.task.id, started.task.id);
  assert.equal(result.task.policy, "balanced");
  assert.equal(result.reviewBinding.taskDigest, result.taskDigest);
});

test("orphan temporary files do not overwrite or hide the committed Task", async (t) => {
  const root = await setupProject(t);
  const started = await start(root, "vibe-interrupt-20261208");
  const orphan = join(root, ".vibe", "tasks", `.tmp-interrupted`);
  await writeFile(orphan, "partial bytes", "utf8");
  const fetched = await getTask({ workspaceRoot: root, taskId: started.task.id });
  assert.equal(fetched.task.id, started.task.id);
  assert.equal(fetched.taskDigest, started.taskDigest);
  assert.equal(fetched.ownership, "claude-owned");
});

test("begin_verification always requires a trusted scope and recomputes evidence locally", async (t) => {
  const root = await setupProject(t);
  const external = await mkdtemp(join(tmpdir(), "vibe-external-evidence-"));
  t.after(() => rm(external, { recursive: true, force: true }));
  await writeFile(join(external, "artifact.txt"), "outside the project\n", "utf8");
  let current = await start(root, "vibe-evidence-boundary-20261208");
  current = await transitionTaskCli({ workspaceRoot: root, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event: { type: "begin_implementation" } });
  const before = await getTask({ workspaceRoot: root, taskId: current.task.id });
  await assert.rejects(
    () => transitionTaskCli({
      workspaceRoot: root,
      taskId: current.task.id,
      expectedTaskDigest: current.taskDigest,
      event: {
        type: "begin_verification",
        evidence: { root: external, memoryRoot: root, paths: ["artifact.txt"], digest: "0".repeat(64) },
      },
    }),
    /requires a verification scope/i,
  );
  let unchanged = await getTask({ workspaceRoot: root, taskId: current.task.id });
  assert.equal(unchanged.task.phase, "implement");
  assert.equal(unchanged.taskDigest, before.taskDigest);
  await assert.rejects(
    () => transitionTaskCli({
      workspaceRoot: root,
      taskId: current.task.id,
      expectedTaskDigest: current.taskDigest,
      event: {
        type: "begin_verification",
        scope: { kind: "files" },
        evidence: { root: external, memoryRoot: root, paths: ["artifact.txt"], digest: "0".repeat(64) },
      },
    }),
    /inside the resolved project workspace/i,
  );
  unchanged = await getTask({ workspaceRoot: root, taskId: current.task.id });
  assert.equal(unchanged.task.phase, "implement");
  assert.equal(unchanged.taskDigest, before.taskDigest);
});

test("record_decision persists through the CLI and is rejected in verify", async (t) => {
  const root = await setupProject(t);
  let current = await start(root, "vibe-decision-20261208");
  current = await transitionTaskCli({
    workspaceRoot: root,
    taskId: current.task.id,
    expectedTaskDigest: current.taskDigest,
    event: { type: "record_decision", decision: "Keep the adapter thin" },
  });
  assert.deepEqual(current.task.decisions, ["Keep the adapter thin"]);
  const receipt = await readTaskReceipt(root, current.task.id);
  assert.equal(receipt?.taskDigest, current.taskDigest);
  current = await transitionTaskCli({ workspaceRoot: root, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event: { type: "begin_implementation" } });
  current = await transitionTaskCli({ workspaceRoot: root, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event: { type: "begin_verification", scope: { kind: "files" }, evidence: { paths: ["AGENTS.md"] } } });
  const beforeInvalidDecision = current.taskDigest;
  await assert.rejects(
    () => transitionTaskCli({
      workspaceRoot: root,
      taskId: current.task.id,
      expectedTaskDigest: current.taskDigest,
      event: { type: "record_decision", decision: "Must invalidate verification first" },
    }),
    /Invalidate verification before changing decisions/i,
  );
  const unchanged = await getTask({ workspaceRoot: root, taskId: current.task.id });
  assert.equal(unchanged.taskDigest, beforeInvalidDecision);
  assert.deepEqual(unchanged.task.decisions, ["Keep the adapter thin"]);
});
