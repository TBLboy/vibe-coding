import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { locateMemoryRoot } from "../project.js";
import { stateDir } from "./device-state.js";
const missing = (error) => error?.code === "ENOENT";
export function digestId(value, length = 24) {
    return createHash("sha256").update(value).digest("hex").slice(0, length);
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
 * Project root used for Workbench state and sync: the shared memory root when the
 * project has one (resolved by the single resolver in project.ts), otherwise, for a
 * project that is not initialized yet, the Git top-level or the start directory.
 */
export async function resolveProjectRoot(start, allowFresh = false) {
    let location;
    try {
        location = await locateMemoryRoot(start);
    }
    catch {
        return null;
    }
    if (location.memoryExists)
        return location.memoryRoot;
    if (!allowFresh)
        return null;
    const top = gitOutput(location.workspaceRoot, ["rev-parse", "--show-toplevel"]);
    return top ? await realpath(top).catch(() => top) : location.workspaceRoot;
}
export function syncDir(realRoot, env = process.env) {
    return join(stateDir(realRoot, env), "sync");
}
export function syncPaths(realRoot, env = process.env) {
    const dir = syncDir(realRoot, env);
    return {
        dir,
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
    await writeJsonFile(syncPaths(root, env).disconnect, { schemaVersion: 1, token, requestedAt: Date.now() });
    return token;
}
export async function disconnectRequested(root, env = process.env) {
    try {
        await lstat(syncPaths(root, env).disconnect);
        return true;
    }
    catch (error) {
        if (missing(error))
            return false;
        throw error;
    }
}
export async function endDisconnect(root, token, env = process.env) {
    const path = syncPaths(root, env).disconnect;
    const value = await readJsonFile(path).catch(() => null);
    if (value?.token === token)
        await removeFile(path);
}
/** A successful explicit connect clears any stale disconnect intent. */
export async function clearDisconnect(root, env = process.env) {
    await removeFile(syncPaths(root, env).disconnect);
}
