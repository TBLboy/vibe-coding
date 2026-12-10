import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { resolveMemoryRoot } from "../../core/memory-root.js";
import { stateDir } from "../../workbench/device-state.js";
const missing = (error) => error?.code === "ENOENT";
export function digestId(value, length = 24) {
    return createHash("sha256").update(value).digest("hex").slice(0, length);
}
async function isDirectory(path) {
    try {
        return (await lstat(path)).isDirectory();
    }
    catch (error) {
        if (missing(error))
            return false;
        throw error;
    }
}
function hasMemorySync(candidate) {
    try {
        return statSync(join(candidate, ".vibe")).isDirectory();
    }
    catch {
        return false;
    }
}
function gitOutput(cwd, args) {
    try {
        const output = execFileSync("git", ["-C", cwd, ...args], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 5_000,
            windowsHide: true,
        }).trim();
        return output || null;
    }
    catch {
        return null;
    }
}
/**
 * Resolve the shared project memory root using the OpenCode baseline:
 * - canonicalize the start path;
 * - use the Git top-level as the workspace root when available;
 * - for Git worktrees, prefer the main worktree root's `.vibe/`;
 * - otherwise use the nearest ancestor containing `.vibe/`.
 *
 * A fresh project resolves to its Git top-level (or explicit non-Git root) only
 * when allowFresh is requested; binding is still required before any sync.
 */
export async function resolveProjectRoot(start, allowFresh = false) {
    let cwd;
    try {
        cwd = await realpath(resolve(start));
    }
    catch {
        return null;
    }
    const top = gitOutput(cwd, ["rev-parse", "--show-toplevel"]);
    let workspace = cwd;
    if (top) {
        try {
            workspace = await realpath(top);
        }
        catch {
            workspace = top;
        }
    }
    // A linked worktree shares the main worktree's .vibe/ memory root.
    const common = gitOutput(workspace, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
        ?? gitOutput(workspace, ["rev-parse", "--git-common-dir"]);
    if (common) {
        const commonRoot = resolve(workspace, common, "..");
        if (await isDirectory(join(commonRoot, ".vibe"))) {
            try {
                return await realpath(commonRoot);
            }
            catch {
                return commonRoot;
            }
        }
    }
    const memory = resolveMemoryRoot(workspace, hasMemorySync);
    if (await isDirectory(join(memory, ".vibe")))
        return memory;
    return allowFresh ? workspace : null;
}
export function codexSyncDir(realRoot, env = process.env) {
    return join(stateDir(realRoot, env), "codex-sync");
}
export function codexSyncPaths(realRoot, env = process.env) {
    const dir = codexSyncDir(realRoot, env);
    return {
        dir,
        sessions: join(dir, "sessions"),
        hosts: join(dir, "hosts"),
        activity: join(dir, "activity"),
        urgent: join(dir, "urgent"),
        daemon: join(dir, "daemon.json"),
        daemonLock: join(dir, "daemon.lock"),
        disconnect: join(dir, "disconnect.json"),
        log: join(dir, "daemon.log"),
        result: join(dir, "last-result.json"),
    };
}
export async function ensurePrivateDir(dir) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
}
export async function readJsonFile(path) {
    try {
        return JSON.parse(await readFile(path, "utf8"));
    }
    catch (error) {
        if (missing(error))
            return null;
        throw error;
    }
}
export async function writeJsonFile(path, value) {
    await ensurePrivateDir(dirname(path));
    const tmp = join(dirname(path), `.tmp-${randomUUID()}`);
    try {
        await writeFile(tmp, JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
        await rename(tmp, path);
    }
    finally {
        await rm(tmp, { force: true });
    }
}
export async function removeFile(path) {
    await rm(path, { force: true });
}
export async function touchFile(path) {
    await ensurePrivateDir(dirname(path));
    const handle = await (await import("node:fs/promises")).open(path, "a", 0o600);
    try {
        const now = new Date();
        await handle.utimes(now, now);
    }
    finally {
        await handle.close();
    }
}
export async function mtimeMs(path) {
    try {
        return (await lstat(path)).mtimeMs;
    }
    catch (error) {
        if (missing(error))
            return null;
        throw error;
    }
}
export function envInt(name, fallback, env = process.env) {
    const raw = env[name];
    if (raw === undefined || !/^[0-9]+$/u.test(raw))
        return fallback;
    const value = Number(raw);
    return Number.isSafeInteger(value) ? value : fallback;
}
/** Fail-closed marker: a disconnect is in progress and no new daemon may start. */
export async function beginDisconnect(root, env = process.env) {
    const token = randomUUID();
    await writeJsonFile(codexSyncPaths(root, env).disconnect, { schemaVersion: 1, token, requestedAt: Date.now() });
    return token;
}
export async function disconnectRequested(root, env = process.env) {
    try {
        await lstat(codexSyncPaths(root, env).disconnect);
        return true;
    }
    catch (error) {
        if (missing(error))
            return false;
        throw error;
    }
}
export async function endDisconnect(root, token, env = process.env) {
    const path = codexSyncPaths(root, env).disconnect;
    const value = await readJsonFile(path).catch(() => null);
    if (value?.token === token)
        await removeFile(path);
}
/** A successful explicit connect clears any stale disconnect intent. */
export async function clearDisconnect(root, env = process.env) {
    await removeFile(codexSyncPaths(root, env).disconnect);
}
