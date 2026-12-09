import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { PROJECT_SKILL_ROOT } from "../../shared/team-contracts/layout.js";
import { VibeCliError } from "./errors.js";
import { createJsonFile, exists, fileDigest, isWithin, readJsonFile, replaceJsonFile, sha256 } from "./paths.js";
export function codexHome() {
    return process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
}
export function memoryRootDigest(memoryRoot) {
    return sha256(memoryRoot);
}
export function taskReceiptPath(memoryRoot, taskId) {
    const path = resolve(codexHome(), "vibe-coding", "task-receipts", memoryRootDigest(memoryRoot), `${taskId}.json`);
    if ([".vibe", PROJECT_SKILL_ROOT].some(dir => isWithin(resolve(memoryRoot, dir), path)))
        throw new VibeCliError("UNSAFE_PATH", "CODEX_HOME receipt cannot be inside the shared asset tree");
    return path;
}
function validateReceipt(value) {
    if (!value || typeof value !== "object" || Array.isArray(value))
        return false;
    const receipt = value;
    if (receipt.version !== 1 || receipt.owner !== "codex" || typeof receipt.memoryRootDigest !== "string" || typeof receipt.taskId !== "string" || typeof receipt.policy !== "string" || typeof receipt.taskDigest !== "string")
        return false;
    if (!["fast", "balanced", "strict"].includes(receipt.policy))
        return false;
    if (receipt.review !== undefined) {
        const review = receipt.review;
        if (!review || typeof review.reviewerAgentId !== "string" || typeof review.reviewedTaskDigest !== "string" || !(typeof review.reviewedEvidenceDigest === "string" || review.reviewedEvidenceDigest === null) || !["go", "conditional", "no-go"].includes(String(review.verdict)))
            return false;
    }
    return true;
}
export async function readTaskReceipt(memoryRoot, taskId) {
    const path = taskReceiptPath(memoryRoot, taskId);
    if (!await exists(path))
        return null;
    let value;
    try {
        value = await readJsonFile(path);
    }
    catch (error) {
        throw new VibeCliError("TASK_INVALID", `Task receipt is not valid JSON: ${path}`, 2, {
            cause: error instanceof Error ? error.message : String(error),
        });
    }
    if (!validateReceipt(value))
        throw new VibeCliError("TASK_INVALID", `Task receipt is invalid: ${path}`);
    if (value.memoryRootDigest !== memoryRootDigest(memoryRoot) || value.taskId !== taskId) {
        throw new VibeCliError("TASK_NOT_OWNED", `Task receipt does not match this project: ${path}`);
    }
    return value;
}
export async function writeTaskReceiptForRoot(memoryRoot, receipt) {
    const full = {
        version: 1,
        owner: "codex",
        memoryRootDigest: memoryRootDigest(memoryRoot),
        taskId: receipt.taskId,
        policy: receipt.policy,
        taskDigest: receipt.taskDigest,
        ...(receipt.review ? { review: receipt.review } : {}),
    };
    const path = taskReceiptPath(memoryRoot, full.taskId);
    if (await exists(path))
        await replaceJsonFile(path, full);
    else
        await createJsonFile(path, full);
    return full;
}
export async function taskFileMatchesReceipt(taskFile, receipt) {
    return await fileDigest(taskFile) === receipt.taskDigest;
}
