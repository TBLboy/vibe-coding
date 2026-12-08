import { readFile, unlink } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { evidenceCurrent, fingerprintArtifacts, type ArtifactEvidence } from "../core/artifact-evidence.ts";
import { createTask, ENGINEERING_RISKS, transitionTask, type EngineeringRisk, type Task, type TaskEvent, type VerificationScope } from "../core/task-machine.ts";
import { validateTaskRecord } from "../core/task-record.ts";
import { VibeCliError } from "./errors.ts";
import { assertSafeId, canonicalPath, createJsonFile, exists, fileDigest, isWithin, jsonText, readJsonFile, replaceJsonFile, sha256 } from "./paths.ts";
import { inspectProject, type ProjectInspection } from "./project.ts";
import {
  readTaskReceipt,
  taskFileMatchesReceipt,
  taskReceiptPath,
  writeTaskReceiptForRoot,
  type ReviewReceipt,
} from "./task-receipt.ts";

const TRANSITION_EVENTS = new Set([
  "begin_implementation",
  "begin_verification",
  "invalidate_verification",
  "record_decision",
  "verification_passed",
  "verification_failed",
  "block",
  "resume",
  "cancel",
]);

export interface ReviewBinding {
  taskDigest: string;
  evidenceDigest: string | null;
  verificationStatus: string;
}

interface LoadedTask {
  inspection: ProjectInspection;
  task: Task;
  taskDigest: string;
  taskFile: string;
}

function requireMemory(inspection: ProjectInspection): void {
  if (!inspection.memoryExists) {
    throw new VibeCliError("PROJECT_NOT_FOUND", `No .vibe/ memory root exists at ${inspection.memoryRoot}`);
  }
}

function taskPath(inspection: ProjectInspection, taskId: string): string {
  assertSafeId(taskId);
  return resolve(inspection.memoryRoot, ".vibe", "tasks", `${taskId}.json`);
}

function validateTask(task: unknown, taskId: string): asserts task is Task {
  const problems = validateTaskRecord(task, taskId);
  if (problems.length) throw new VibeCliError("TASK_INVALID", `Task validation failed: ${problems.join("; ")}`);
}

async function assertEvidenceInsideProject(evidence: ArtifactEvidence | undefined, inspection: ProjectInspection): Promise<void> {
  if (!evidence) return;
  if (evidence.root !== undefined) {
    if (typeof evidence.root !== "string" || !evidence.root.trim() || !isAbsolute(evidence.root)) {
      throw new VibeCliError("UNSAFE_PATH", "Evidence root must be an absolute path");
    }
    const root = await canonicalPath(evidence.root);
    if (!isWithin(inspection.workspaceRoot, root)) {
      throw new VibeCliError("UNSAFE_PATH", "Evidence root must stay inside the resolved project workspace");
    }
  }
  if (evidence.memoryRoot !== undefined) {
    if (typeof evidence.memoryRoot !== "string" || !evidence.memoryRoot.trim() || !isAbsolute(evidence.memoryRoot)) {
      throw new VibeCliError("UNSAFE_PATH", "Evidence memoryRoot must be an absolute path");
    }
    const memoryRoot = await canonicalPath(evidence.memoryRoot);
    if (memoryRoot !== inspection.memoryRoot) {
      throw new VibeCliError("UNSAFE_PATH", "Evidence memoryRoot must match the resolved project memory root");
    }
  }
}

async function loadTask(workspaceRoot: string, taskId: string): Promise<LoadedTask> {
  const inspection = await inspectProject(workspaceRoot);
  requireMemory(inspection);
  const taskFile = taskPath(inspection, taskId);
  let task: unknown;
  try {
    task = await readJsonFile(taskFile);
  } catch (error) {
    if (error instanceof VibeCliError && error.code === "TASK_NOT_FOUND") throw error;
    throw new VibeCliError("TASK_INVALID", `Unable to read Task ${taskId}`);
  }
  validateTask(task, taskId);
  await assertEvidenceInsideProject(task.verification.evidence, inspection);
  const text = await readFile(taskFile, "utf8");
  return { inspection, task, taskDigest: sha256(text), taskFile };
}

function reviewBinding(task: Task, taskDigest: string): ReviewBinding {
  return {
    taskDigest,
    evidenceDigest: task.verification.evidence?.digest ?? null,
    verificationStatus: task.verification.status,
  };
}

function makeTaskId(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "task";
  const now = new Date();
  const stamp = now.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return `vibe-${slug}-${stamp.slice(0, 8)}-${stamp.slice(8)}`;
}

function requireOwnedReceipt(inspection: ProjectInspection, taskId: string, taskDigest: string, expectedDigest: string, policy: Task["policy"]) {
  if (expectedDigest !== taskDigest) {
    throw new VibeCliError("CONCURRENT_MODIFICATION", "Task changed since it was read", 3);
  }
  return readTaskReceipt(inspection.memoryRoot, taskId).then(async (receipt) => {
    if (!receipt) throw new VibeCliError("TASK_NOT_OWNED", "This Task has no Codex ownership receipt");
    if (receipt.policy !== policy) {
      throw new VibeCliError("TASK_INVALID", "Task receipt policy does not match the Task");
    }
    if (!await taskFileMatchesReceipt(taskPath(inspection, taskId), receipt)) {
      throw new VibeCliError("CONCURRENT_MODIFICATION", "Task digest does not match its ownership receipt", 3);
    }
    return receipt;
  });
}

export async function startTask(input: {
  workspaceRoot: string;
  task: {
    id?: string;
    title: string;
    goal: string;
    doneWhen?: string[];
    policy: "fast" | "balanced" | "strict";
    engineeringRisk?: EngineeringRisk;
  };
}) {
  if (!input || !input.task || typeof input.task !== "object") {
    throw new VibeCliError("INVALID_INPUT", "task object is required");
  }
  if (typeof input.task.title !== "string" || !input.task.title.trim() || typeof input.task.goal !== "string" || !input.task.goal.trim()) {
    throw new VibeCliError("INVALID_INPUT", "task.title and task.goal are required");
  }
  if (!["fast", "balanced", "strict"].includes(input.task.policy)) {
    throw new VibeCliError("INVALID_INPUT", "task.policy must be fast, balanced or strict");
  }
  const doneWhen = input.task.doneWhen ?? [];
  if (!Array.isArray(doneWhen) || doneWhen.some(item => typeof item !== "string")) {
    throw new VibeCliError("INVALID_INPUT", "task.doneWhen must be an array of strings");
  }
  if (input.task.engineeringRisk !== undefined && !ENGINEERING_RISKS.includes(input.task.engineeringRisk)) {
    throw new VibeCliError("INVALID_INPUT", "task.engineeringRisk must be quick, standard or strict");
  }
  const inspection = await inspectProject(input.workspaceRoot);
  requireMemory(inspection);
  const id = input.task.id ?? makeTaskId(input.task.title);
  assertSafeId(id);
  const target = taskPath(inspection, id);
  if (await exists(target) || await exists(taskReceiptPath(inspection.memoryRoot, id))) {
    throw new VibeCliError("EXISTING_ASSET_CONFLICT", `Task already exists: ${id}`);
  }
  const task = createTask({
    id,
    title: input.task.title,
    goal: input.task.goal,
    doneWhen,
    policy: input.task.policy,
  });
  if (input.task.engineeringRisk) task.engineeringRisk = input.task.engineeringRisk;
  validateTask(task, id);
  const taskDigest = sha256(jsonText(task));
  let taskCreated = false;
  try {
    await createJsonFile(target, task);
    taskCreated = true;
    await writeTaskReceiptForRoot(inspection.memoryRoot, { taskId: id, policy: task.policy, taskDigest });
  } catch (error) {
    let cleanup: "not_needed" | "removed" | "failed" | "changed" = "not_needed";
    if (taskCreated) {
      try {
        cleanup = await fileDigest(target) !== taskDigest
          ? "changed"
          : await unlink(target).then(() => "removed", () => "failed");
      } catch {
        cleanup = "failed";
      }
    }
    if (error instanceof VibeCliError && cleanup !== "failed") throw error;
    throw new VibeCliError("HOST_UNAVAILABLE", "Task start did not complete; no ownership receipt was accepted", 4, {
      taskId: id,
      cleanup,
      cause: error instanceof Error ? error.message : String(error),
    });
  }
  return { task, taskDigest, reviewBinding: reviewBinding(task, taskDigest), memoryRoot: inspection.memoryRoot };
}

export async function getTask(input: { workspaceRoot: string; taskId: string }) {
  const loaded = await loadTask(input.workspaceRoot, input.taskId);
  let ownership: "codex-owned" | "external" | "corrupt" = "external";
  let writable = false;
  try {
    const receipt = await readTaskReceipt(loaded.inspection.memoryRoot, input.taskId);
    if (receipt && receipt.taskDigest === loaded.taskDigest && receipt.policy === loaded.task.policy) {
      ownership = "codex-owned";
      writable = true;
    } else if (receipt) {
      ownership = "corrupt";
    }
  } catch {
    ownership = "corrupt";
  }
  return {
    task: loaded.task,
    taskDigest: loaded.taskDigest,
    reviewBinding: reviewBinding(loaded.task, loaded.taskDigest),
    ownership,
    writable,
    nextRequiredAction: loaded.task.nextAction ?? nextRequiredAction(loaded.task),
  };
}

function nextRequiredAction(task: Task): string | undefined {
  if (task.status === "completed" || task.status === "cancelled") return undefined;
  if (task.status === "blocked") return "Resolve the blocker, then use resume.";
  return task.phase === "prepare" ? "begin_implementation" : task.phase === "implement" ? "begin_verification" : task.phase === "verify" ? "verification_passed or verification_failed" : task.phase === "review" ? "apply-review" : undefined;
}

export async function transitionTaskCli(input: {
  workspaceRoot: string;
  taskId: string;
  expectedTaskDigest: string;
  event: Record<string, unknown>;
}) {
  const loaded = await loadTask(input.workspaceRoot, input.taskId);
  if (!TRANSITION_EVENTS.has(String(input.event?.type))) {
    throw new VibeCliError("INVALID_TRANSITION", "Unsupported transition event; use task apply-review for review verdicts");
  }
  const receipt = await requireOwnedReceipt(loaded.inspection, input.taskId, loaded.taskDigest, input.expectedTaskDigest, loaded.task.policy);
  let event = input.event;
  if (event.type === "begin_verification") {
    if (!event.scope || typeof event.scope !== "object" || Array.isArray(event.scope)) {
      throw new VibeCliError("INVALID_TRANSITION", "begin_verification requires a verification scope");
    }
    if (event.evidence !== undefined && (!event.evidence || typeof event.evidence !== "object" || Array.isArray(event.evidence))) {
      throw new VibeCliError("INVALID_TRANSITION", "begin_verification evidence must be an object when present");
    }
    const suppliedEvidence = event.evidence as ArtifactEvidence | undefined;
    await assertEvidenceInsideProject(suppliedEvidence, loaded.inspection);
    let evidence: ArtifactEvidence;
    try {
      evidence = await fingerprintArtifacts(
        loaded.inspection.workspaceRoot,
        suppliedEvidence?.paths ?? [],
        event.scope as VerificationScope,
        loaded.inspection.memoryRoot,
      );
    } catch (error) {
      throw new VibeCliError("INVALID_TRANSITION", error instanceof Error ? error.message : String(error));
    }
    event = { ...event, evidence };
  }
  if (event.type === "verification_passed" && event.status !== undefined && !["passed", "not_applicable"].includes(String(event.status))) {
    throw new VibeCliError("INVALID_TRANSITION", "verification_passed status must be passed or not_applicable");
  }
  if (event.type === "verification_passed" && loaded.task.verification.evidence && !await evidenceCurrent(loaded.task.verification.evidence)) {
    throw new VibeCliError("STALE_EVIDENCE", "Verification evidence is stale; re-run verification", 3);
  }
  let updated: Task;
  try {
    updated = transitionTask(loaded.task, event as TaskEvent);
  } catch (error) {
    throw new VibeCliError("INVALID_TRANSITION", error instanceof Error ? error.message : String(error));
  }
  validateTask(updated, input.taskId);
  const updatedDigest = await replaceJsonFile(loaded.taskFile, updated, loaded.taskDigest);
  await writeTaskReceiptForRoot(loaded.inspection.memoryRoot, {
    taskId: input.taskId,
    policy: updated.policy,
    taskDigest: updatedDigest,
    ...(receipt.review ? { review: receipt.review } : {}),
  });
  return { task: updated, taskDigest: updatedDigest, reviewBinding: reviewBinding(updated, updatedDigest), memoryRoot: loaded.inspection.memoryRoot };
}

export async function applyReview(input: {
  workspaceRoot: string;
  taskId: string;
  expectedTaskDigest: string;
  reviewerAgentId: string;
  reviewedTaskDigest: string;
  reviewedEvidenceDigest: string | null;
  review: {
    verdict: "go" | "conditional" | "no-go";
    findings: Array<Record<string, unknown>>;
    requiresUserDecision?: boolean;
  };
}) {
  if (!input.review || typeof input.review !== "object" || Array.isArray(input.review)) {
    throw new VibeCliError("INVALID_REVIEW", "review object is required");
  }
  if (!Array.isArray(input.review.findings)) {
    throw new VibeCliError("INVALID_REVIEW", "review.findings must be an array");
  }
  for (const finding of input.review.findings) {
    if (!finding || typeof finding !== "object" || Array.isArray(finding) ||
      !["critical", "major", "minor"].includes(String(finding.severity)) ||
      ["requirement", "location", "problem", "requiredChange"].some((key) => typeof finding[key] !== "string" || !String(finding[key]).trim())) {
      throw new VibeCliError("INVALID_REVIEW", "Each finding requires severity and nonempty requirement, location, problem and requiredChange fields");
    }
  }
  if (!input.reviewerAgentId?.trim()) throw new VibeCliError("REVIEWER_ID_REQUIRED", "reviewerAgentId is required");
  if (input.review.requiresUserDecision !== undefined && typeof input.review.requiresUserDecision !== "boolean") {
    throw new VibeCliError("INVALID_REVIEW", "requiresUserDecision must be a boolean when present");
  }
  const loaded = await loadTask(input.workspaceRoot, input.taskId);
  const receipt = await requireOwnedReceipt(loaded.inspection, input.taskId, loaded.taskDigest, input.expectedTaskDigest, loaded.task.policy);
  if (loaded.task.policy !== "strict" || loaded.task.phase !== "review") {
    throw new VibeCliError("INVALID_REVIEW", "Review can only be applied to a strict Task in review phase");
  }
  if (input.reviewedTaskDigest !== loaded.taskDigest) {
    throw new VibeCliError("STALE_REVIEW", "Reviewer examined an older Task digest", 3);
  }
  const currentEvidenceDigest = loaded.task.verification.evidence?.digest ?? null;
  if (input.reviewedEvidenceDigest !== currentEvidenceDigest) {
    throw new VibeCliError("STALE_REVIEW", "Reviewer examined an older evidence digest", 3);
  }
  if (loaded.task.verification.evidence && !await evidenceCurrent(loaded.task.verification.evidence)) {
    throw new VibeCliError("STALE_EVIDENCE", "Verification evidence is stale; re-run verification", 3);
  }
  if (!["go", "conditional", "no-go"].includes(input.review.verdict)) {
    throw new VibeCliError("INVALID_REVIEW", "Review verdict is invalid");
  }
  if (input.review.verdict === "go" && input.review.findings.length) {
    throw new VibeCliError("INVALID_REVIEW", "A go verdict requires no findings");
  }
  if (input.review.verdict === "go" && input.review.requiresUserDecision === true) {
    throw new VibeCliError("INVALID_REVIEW", "A go verdict cannot require a user decision");
  }
  if (input.review.verdict !== "go" && input.review.findings.length === 0) {
    throw new VibeCliError("INVALID_REVIEW", "A non-go verdict requires at least one finding");
  }
  const event: TaskEvent = input.review.verdict === "go"
    ? { type: "review_go" }
    : {
        type: "review_changes_required",
        verdict: input.review.verdict,
        findings: input.review.findings as never,
        requiresUserDecision: input.review.requiresUserDecision,
      };
  let updated: Task;
  try {
    updated = transitionTask(loaded.task, event);
  } catch (error) {
    throw new VibeCliError("INVALID_REVIEW", error instanceof Error ? error.message : String(error));
  }
  validateTask(updated, input.taskId);
  const updatedDigest = await replaceJsonFile(loaded.taskFile, updated, loaded.taskDigest);
  const review: ReviewReceipt = {
    reviewerAgentId: input.reviewerAgentId,
    reviewedTaskDigest: input.reviewedTaskDigest,
    reviewedEvidenceDigest: input.reviewedEvidenceDigest,
    verdict: input.review.verdict,
  };
  await writeTaskReceiptForRoot(loaded.inspection.memoryRoot, {
    taskId: input.taskId,
    policy: updated.policy,
    taskDigest: updatedDigest,
    review,
  });
  return { task: updated, taskDigest: updatedDigest, reviewBinding: reviewBinding(updated, updatedDigest), receiptReview: review, memoryRoot: loaded.inspection.memoryRoot };
}
