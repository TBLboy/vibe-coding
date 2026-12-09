import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Mode } from "../core/policy.ts";
import { PROJECT_SKILL_ROOT } from "../../shared/team-contracts/layout.ts";
import { VibeCliError } from "./errors.ts";
import { createJsonFile, exists, fileDigest, isWithin, readJsonFile, replaceJsonFile, sha256 } from "./paths.ts";

export interface ReviewReceipt {
  reviewerAgentId: string;
  reviewedTaskDigest: string;
  reviewedEvidenceDigest: string | null;
  verdict: "go" | "conditional" | "no-go";
}

export interface TaskReceipt {
  version: 1;
  owner: "codex";
  memoryRootDigest: string;
  taskId: string;
  policy: Mode;
  taskDigest: string;
  review?: ReviewReceipt;
}

export function codexHome(): string {
  return process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
}

export function memoryRootDigest(memoryRoot: string): string {
  return sha256(memoryRoot);
}

export function taskReceiptPath(memoryRoot: string, taskId: string): string {
  const path = resolve(codexHome(), "vibe-coding", "task-receipts", memoryRootDigest(memoryRoot), `${taskId}.json`);
  if ([".vibe", PROJECT_SKILL_ROOT].some(dir => isWithin(resolve(memoryRoot, dir), path))) throw new VibeCliError("UNSAFE_PATH", "CODEX_HOME receipt cannot be inside the shared asset tree");
  return path;
}

function validateReceipt(value: unknown): value is TaskReceipt {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const receipt = value as Record<string, unknown>;
  if (receipt.version !== 1 || receipt.owner !== "codex" || typeof receipt.memoryRootDigest !== "string" || typeof receipt.taskId !== "string" || typeof receipt.policy !== "string" || typeof receipt.taskDigest !== "string") return false;
  if (!["fast", "balanced", "strict"].includes(receipt.policy)) return false;
  if (receipt.review !== undefined) {
    const review = receipt.review as Record<string, unknown> | null;
    if (!review || typeof review.reviewerAgentId !== "string" || typeof review.reviewedTaskDigest !== "string" || !(typeof review.reviewedEvidenceDigest === "string" || review.reviewedEvidenceDigest === null) || !["go", "conditional", "no-go"].includes(String(review.verdict))) return false;
  }
  return true;
}

export async function readTaskReceipt(memoryRoot: string, taskId: string): Promise<TaskReceipt | null> {
  const path = taskReceiptPath(memoryRoot, taskId);
  if (!await exists(path)) return null;
  let value: unknown;
  try {
    value = await readJsonFile(path);
  } catch (error) {
    throw new VibeCliError("TASK_INVALID", `Task receipt is not valid JSON: ${path}`, 2, {
      cause: error instanceof Error ? error.message : String(error),
    });
  }
  if (!validateReceipt(value)) throw new VibeCliError("TASK_INVALID", `Task receipt is invalid: ${path}`);
  if (value.memoryRootDigest !== memoryRootDigest(memoryRoot) || value.taskId !== taskId) {
    throw new VibeCliError("TASK_NOT_OWNED", `Task receipt does not match this project: ${path}`);
  }
  return value;
}

export async function writeTaskReceiptForRoot(memoryRoot: string, receipt: {
  taskId: string;
  policy: Mode;
  taskDigest: string;
  review?: ReviewReceipt;
}): Promise<TaskReceipt> {
  const full: TaskReceipt = {
    version: 1,
    owner: "codex",
    memoryRootDigest: memoryRootDigest(memoryRoot),
    taskId: receipt.taskId,
    policy: receipt.policy,
    taskDigest: receipt.taskDigest,
    ...(receipt.review ? { review: receipt.review } : {}),
  };
  const path = taskReceiptPath(memoryRoot, full.taskId);
  if (await exists(path)) await replaceJsonFile(path, full);
  else await createJsonFile(path, full);
  return full;
}

export async function taskFileMatchesReceipt(taskFile: string, receipt: TaskReceipt): Promise<boolean> {
  return await fileDigest(taskFile) === receipt.taskDigest;
}
