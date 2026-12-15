import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyProjectInit, prepareProjectInit } from "../runtime/project.ts";
import { applyReview, getTask, startTask, transitionTaskCli } from "../runtime/task.ts";
import { readTaskReceipt } from "../runtime/task-receipt.ts";

async function setupStrictReview(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "vibe-review-"));
  const stateHome = await mkdtemp(join(tmpdir(), "vibe-review-home-"));
  const saved = process.env.VIBE_STATE_HOME;
  process.env.VIBE_STATE_HOME = stateHome;
  t.after(async () => {
    if (saved === undefined) delete process.env.VIBE_STATE_HOME; else process.env.VIBE_STATE_HOME = saved;
    await rm(root, { recursive: true, force: true });
    await rm(stateHome, { recursive: true, force: true });
  });
  const prepared = await prepareProjectInit(root);
  await applyProjectInit({ workspaceRoot: root, previewToken: prepared.previewToken, userApproved: true });
  await writeFile(join(root, "artifact.txt"), "first version\n", "utf8");
  let current = await startTask({
    workspaceRoot: root,
    task: { id: "vibe-strict-review-20261208", title: "Strict review", goal: "Review bound evidence", doneWhen: ["artifact verified"], policy: "strict", engineeringRisk: "strict" },
  });
  current = await transitionTaskCli({ workspaceRoot: root, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event: { type: "begin_implementation" } });
  current = await transitionTaskCli({
    workspaceRoot: root,
    taskId: current.task.id,
    expectedTaskDigest: current.taskDigest,
    event: { type: "begin_verification", scope: { kind: "files" }, evidence: { paths: ["artifact.txt"] } },
  });
  current = await transitionTaskCli({
    workspaceRoot: root,
    taskId: current.task.id,
    expectedTaskDigest: current.taskDigest,
    event: { type: "verification_passed", summary: "Artifact check passed", checks: ["artifact hash inspected"] },
  });
  assert.equal(current.task.phase, "review");
  return { root, current };
}

test("a strict reviewer verdict can complete only with matching Task and evidence digests", async (t) => {
  const { root } = await setupStrictReview(t);
  const fetched = await getTask({ workspaceRoot: root, taskId: "vibe-strict-review-20261208" });
  const result = await applyReview({
    workspaceRoot: root,
    taskId: fetched.task.id,
    expectedTaskDigest: fetched.taskDigest,
    reviewerAgentId: "fresh-child-1",
    reviewedTaskDigest: fetched.taskDigest,
    reviewedEvidenceDigest: fetched.reviewBinding.evidenceDigest,
    review: { verdict: "go", findings: [] },
  });
  assert.equal(result.task.status, "completed");
  assert.equal(result.task.review?.verdict, "go");
});

test("old evidence or old Task digests cannot apply a reviewer verdict", async (t) => {
  const { root } = await setupStrictReview(t);
  const fetched = await getTask({ workspaceRoot: root, taskId: "vibe-strict-review-20261208" });
  await writeFile(join(root, "artifact.txt"), "changed after review\n", "utf8");
  await assert.rejects(
    () => applyReview({
      workspaceRoot: root,
      taskId: fetched.task.id,
      expectedTaskDigest: fetched.taskDigest,
      reviewerAgentId: "fresh-child-2",
      reviewedTaskDigest: fetched.taskDigest,
      reviewedEvidenceDigest: fetched.reviewBinding.evidenceDigest,
      review: { verdict: "go", findings: [] },
    }),
    (error: unknown) => error instanceof Error && /stale/i.test(error.message),
  );
});

test("a reviewer cannot change the Task and retain an old verdict", async (t) => {
  const { root } = await setupStrictReview(t);
  const fetched = await getTask({ workspaceRoot: root, taskId: "vibe-strict-review-20261208" });
  const taskFile = join(root, ".vibe", "tasks", `${fetched.task.id}.json`);
  const task = JSON.parse(await readFile(taskFile, "utf8"));
  task.nextAction = "Reviewer changed the Task";
  await writeFile(taskFile, JSON.stringify(task, null, 2) + "\n", "utf8");
  await assert.rejects(
    () => applyReview({
      workspaceRoot: root,
      taskId: fetched.task.id,
      expectedTaskDigest: fetched.taskDigest,
      reviewerAgentId: "fresh-child-3",
      reviewedTaskDigest: fetched.taskDigest,
      reviewedEvidenceDigest: fetched.reviewBinding.evidenceDigest,
      review: { verdict: "go", findings: [] },
    }),
    (error: unknown) => error instanceof Error && /changed|receipt/i.test(error.message),
  );
});

const finding = {
  severity: "major" as const,
  requirement: "REV-03",
  location: "artifact.txt:1",
  problem: "The evidence does not demonstrate the required behavior.",
  requiredChange: "Add the missing observable evidence.",
};

test("malformed reviewer input is rejected before any Task mutation", async (t) => {
  const { root } = await setupStrictReview(t);
  const fetched = await getTask({ workspaceRoot: root, taskId: "vibe-strict-review-20261208" });
  await assert.rejects(
    () => applyReview({
      workspaceRoot: root,
      taskId: fetched.task.id,
      expectedTaskDigest: fetched.taskDigest,
      reviewerAgentId: "fresh-child-malformed",
      reviewedTaskDigest: fetched.taskDigest,
      reviewedEvidenceDigest: fetched.reviewBinding.evidenceDigest,
      review: { verdict: "conditional", findings: null as never },
    }),
    /findings must be an array/i,
  );
  const unchanged = await getTask({ workspaceRoot: root, taskId: fetched.task.id });
  assert.equal(unchanged.task.phase, "review");
  assert.equal(unchanged.taskDigest, fetched.taskDigest);
});

test("blank reviewer finding fields are rejected before any Task mutation", async (t) => {
  const { root } = await setupStrictReview(t);
  const fetched = await getTask({ workspaceRoot: root, taskId: "vibe-strict-review-20261208" });
  await assert.rejects(
    () => applyReview({
      workspaceRoot: root,
      taskId: fetched.task.id,
      expectedTaskDigest: fetched.taskDigest,
      reviewerAgentId: "fresh-child-blank-finding",
      reviewedTaskDigest: fetched.taskDigest,
      reviewedEvidenceDigest: fetched.reviewBinding.evidenceDigest,
      review: {
        verdict: "conditional",
        findings: [{ severity: "major", requirement: " ", location: "", problem: "\t", requiredChange: "" }],
      },
    }),
    /nonempty requirement, location, problem and requiredChange/i,
  );
  const unchanged = await getTask({ workspaceRoot: root, taskId: fetched.task.id });
  assert.equal(unchanged.task.phase, "review");
  assert.equal(unchanged.taskDigest, fetched.taskDigest);
  assert.equal(unchanged.task.review?.repairRounds, 0);
});

test("a user-decision verdict blocks immediately without an automatic repair", async (t) => {
  const { root } = await setupStrictReview(t);
  const fetched = await getTask({ workspaceRoot: root, taskId: "vibe-strict-review-20261208" });
  const result = await applyReview({
    workspaceRoot: root,
    taskId: fetched.task.id,
    expectedTaskDigest: fetched.taskDigest,
    reviewerAgentId: "fresh-child-decision",
    reviewedTaskDigest: fetched.taskDigest,
    reviewedEvidenceDigest: fetched.reviewBinding.evidenceDigest,
    review: { verdict: "conditional", findings: [finding], requiresUserDecision: true },
  });
  assert.equal(result.task.status, "blocked");
  assert.equal(result.task.phase, "review");
  assert.equal(result.task.review?.repairRounds, 0);
  await assert.rejects(
    () => applyReview({
      workspaceRoot: root,
      taskId: fetched.task.id,
      expectedTaskDigest: fetched.taskDigest,
      reviewerAgentId: "fresh-child-replay",
      reviewedTaskDigest: fetched.taskDigest,
      reviewedEvidenceDigest: fetched.reviewBinding.evidenceDigest,
      review: { verdict: "conditional", findings: [finding] },
    }),
    /changed since it was read|digest/i,
  );
});

test("the output example published for the reviewer is accepted for a real strict Task, in both of its shapes", async (t) => {
  const published = await readFile(new URL("../skills/implement/references/reviewer-contract.md", import.meta.url), "utf8");
  const example = published.match(/```json\s*\n([\s\S]*?)```/u)?.[1];
  assert.ok(example, "reviewer-contract.md publishes a JSON example");
  const sample = JSON.parse(example.replaceAll(/"<[^>]*>"/gu, '"x"')) as Record<string, unknown>;
  const run = async (review: Parameters<typeof applyReview>[0]["review"]) => {
    const { root } = await setupStrictReview(t);
    const fetched = await getTask({ workspaceRoot: root, taskId: "vibe-strict-review-20261208" });
    return applyReview({
      workspaceRoot: root,
      taskId: fetched.task.id,
      expectedTaskDigest: fetched.taskDigest,
      reviewerAgentId: "native-subagent-x",
      reviewedTaskDigest: fetched.taskDigest,
      reviewedEvidenceDigest: fetched.reviewBinding.evidenceDigest,
      review,
    });
  };

  const findings = sample.findings as Array<Record<string, unknown>>;
  assert.deepEqual(Object.keys(findings[0]!), ["severity", "requirement", "location", "problem", "requiredChange"], "every finding field of the example is one the Task record knows");
  const clean = await run({ ...sample, verdict: "go", findings: [] });
  assert.equal(clean.task.status, "completed", "go without findings completes the Task");

  const changes = await run({ ...sample, verdict: "conditional", findings: [{ ...findings[0]!, severity: "minor" }] });
  assert.equal(changes.task.phase, "implement", "a verdict with findings sends the Task back to work");
  assert.equal(changes.task.status, "active");
  assert.equal(changes.task.review?.verdict, "conditional");
  assert.equal(changes.task.review?.repairRounds, 1);
  assert.deepEqual(changes.task.review!.findings.map(finding => finding.severity), ["minor"]);
});

test("two automatic repair rounds allow a third required-change verdict to block", async (t) => {
  const { root } = await setupStrictReview(t);
  let current = await getTask({ workspaceRoot: root, taskId: "vibe-strict-review-20261208" });
  const reviewRound = async (view: typeof current) => {
    return applyReview({
      workspaceRoot: root,
      taskId: view.task.id,
      expectedTaskDigest: view.taskDigest,
      reviewerAgentId: `fresh-child-round-${view.task.review?.repairRounds ?? 0}`,
      reviewedTaskDigest: view.reviewBinding.taskDigest,
      reviewedEvidenceDigest: view.reviewBinding.evidenceDigest,
      review: { verdict: "conditional", findings: [finding] },
    });
  };
  let reviewed = await reviewRound(current);
  assert.equal(reviewed.task.phase, "implement");
  assert.equal(reviewed.task.review?.repairRounds, 1);
  current = await getTask({ workspaceRoot: root, taskId: reviewed.task.id });
  let transitioned = await transitionTaskCli({ workspaceRoot: root, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event: { type: "begin_verification", scope: { kind: "files" }, evidence: { paths: ["artifact.txt"] } } });
  transitioned = await transitionTaskCli({ workspaceRoot: root, taskId: transitioned.task.id, expectedTaskDigest: transitioned.taskDigest, event: { type: "verification_passed", summary: "Rechecked artifact", checks: ["artifact hash inspected"] } });
  current = await getTask({ workspaceRoot: root, taskId: transitioned.task.id });
  reviewed = await reviewRound(current);
  assert.equal(reviewed.task.phase, "implement");
  assert.equal(reviewed.task.review?.repairRounds, 2);
  current = await getTask({ workspaceRoot: root, taskId: reviewed.task.id });
  transitioned = await transitionTaskCli({ workspaceRoot: root, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event: { type: "begin_verification", scope: { kind: "files" }, evidence: { paths: ["artifact.txt"] } } });
  transitioned = await transitionTaskCli({ workspaceRoot: root, taskId: transitioned.task.id, expectedTaskDigest: transitioned.taskDigest, event: { type: "verification_passed", summary: "Rechecked artifact again", checks: ["artifact hash inspected"] } });
  current = await getTask({ workspaceRoot: root, taskId: transitioned.task.id });
  reviewed = await reviewRound(current);
  assert.equal(reviewed.task.status, "blocked");
  assert.equal(reviewed.task.review?.repairRounds, 2);
});

test("the reviewer identity and the digests it examined live only in the device-private receipt, never in the Task record", async (t) => {
  const { root } = await setupStrictReview(t);
  const fetched = await getTask({ workspaceRoot: root, taskId: "vibe-strict-review-20261208" });
  const result = await applyReview({
    workspaceRoot: root,
    taskId: fetched.task.id,
    expectedTaskDigest: fetched.taskDigest,
    reviewerAgentId: "reviewer-private-identity",
    reviewedTaskDigest: fetched.taskDigest,
    reviewedEvidenceDigest: fetched.reviewBinding.evidenceDigest,
    review: { verdict: "conditional", findings: [finding] },
  });
  // The Task file is a shared asset: whatever it contains is synced to every device.
  const reviewerKeys = ["reviewerAgentId", "reviewedTaskDigest", "reviewedEvidenceDigest"];
  const taskFile = join(root, ".vibe", "tasks", `${fetched.task.id}.json`);
  const onDisk = JSON.parse(await readFile(taskFile, "utf8"));
  assert.equal(JSON.stringify(onDisk).includes("reviewer-private-identity"), false);
  for (const key of reviewerKeys) {
    assert.equal(JSON.stringify([onDisk, result.task]).includes(`"${key}"`), false, `public Task record exposes ${key}`);
  }
  const receipt = await readTaskReceipt(root, fetched.task.id);
  assert.deepEqual(receipt?.review, {
    reviewerAgentId: "reviewer-private-identity",
    reviewedTaskDigest: fetched.taskDigest,
    reviewedEvidenceDigest: fetched.reviewBinding.evidenceDigest,
    verdict: "conditional",
  });
  assert.equal(receipt?.owner, "codex");
  const reread = await getTask({ workspaceRoot: root, taskId: fetched.task.id });
  assert.equal(JSON.stringify(reread).includes("reviewer-private-identity"), false, "task get never returns the reviewer identity");
  assert.equal(reread.ownership, "codex-owned");
});
