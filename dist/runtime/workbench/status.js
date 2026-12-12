import { syncPaths, readJsonFile, writeJsonFile } from "./paths.js";
export const EMPTY_ASSET_SUMMARY = Object.freeze({ pending: 0, pulled: 0, pushed: 0, skipped: 0, conflicts: 0, bytes: 0 });
export function normalizeAssetSummary(value) {
    if (!value || typeof value !== "object" || Array.isArray(value))
        return { ...EMPTY_ASSET_SUMMARY };
    const candidate = value;
    const count = (key) => typeof candidate[key] === "number" && Number.isFinite(candidate[key]) && candidate[key] >= 0 ? candidate[key] : 0;
    return { pending: count("pending"), pulled: count("pulled"), pushed: count("pushed"), skipped: count("skipped"), conflicts: count("conflicts"), bytes: count("bytes") };
}
function normalizeAssetFields(value) {
    return {
        ...value,
        assets: normalizeAssetSummary(value.assets),
        assetMode: value.assetMode === "polling" || value.assetMode === "unsupported" ? value.assetMode : "sse",
        assetCursor: typeof value.assetCursor === "number" && Number.isSafeInteger(value.assetCursor) && value.assetCursor >= 0 ? value.assetCursor : 0,
        assetHeadSeq: typeof value.assetHeadSeq === "number" && Number.isSafeInteger(value.assetHeadSeq) && value.assetHeadSeq >= 0 ? value.assetHeadSeq : 0,
    };
}
export async function readLastResult(root, env = process.env) {
    const value = await readJsonFile(syncPaths(root, env).result);
    if (!value || value.schemaVersion !== 1 || typeof value.recordedAt !== "number")
        return null;
    return normalizeAssetFields(value);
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
        assets: normalizeAssetSummary(result.assets),
        assetMode: result.assetMode === "polling" || result.assetMode === "unsupported" ? result.assetMode : "sse",
        assetCursor: result.assetCursor,
        assetHeadSeq: result.assetHeadSeq,
    };
    await writeJsonFile(syncPaths(root, env).result, value);
    return value;
}
export async function readDaemonState(root, env = process.env) {
    const value = await readJsonFile(syncPaths(root, env).daemon);
    if (!value || value.schemaVersion !== 1 || value.root !== root)
        return null;
    return normalizeAssetFields(value);
}
