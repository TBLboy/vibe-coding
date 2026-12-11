import { codexSyncPaths, readJsonFile, writeJsonFile } from "./paths.js";
export async function readLastResult(root, env = process.env) {
    const value = await readJsonFile(codexSyncPaths(root, env).result);
    if (!value || value.schemaVersion !== 1 || typeof value.recordedAt !== "number")
        return null;
    return value;
}
export async function writeLastResult(root, trigger, result, env = process.env) {
    const value = {
        schemaVersion: 1,
        root,
        trigger,
        recordedAt: Date.now(),
        ok: result.ok,
        transportOk: result.transportOk,
        needsAttention: result.needsAttention,
        cursor: result.cursor,
        warnings: result.warnings.slice(-50),
        lastError: result.lastError,
        lastSyncAt: result.lastSyncAt,
        pending: result.pending,
        pendingTotal: result.pendingTotal,
        pendingProcessed: result.pendingProcessed,
        pulled: result.pulled,
        pushed: result.pushed,
        skipped: result.skipped,
        conflicts: result.conflicts,
        halted: result.halted,
        phase: result.phase,
    };
    await writeJsonFile(codexSyncPaths(root, env).result, value);
    return value;
}
export async function readDaemonState(root, env = process.env) {
    const value = await readJsonFile(codexSyncPaths(root, env).daemon);
    if (!value || value.schemaVersion !== 1 || value.root !== root)
        return null;
    return value;
}
