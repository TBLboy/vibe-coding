import { randomUUID } from 'node:crypto';
import { processStartIdentity } from "./process-identity.js";
export { processStartIdentity } from "./process-identity.js";
import { lstat, mkdir, readFile, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
const missing = (e) => e.code === 'ENOENT';
const occupied = (e) => ['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EISDIR', 'EPERM', 'EACCES'].includes(e.code ?? '');
const validToken = /^[a-zA-Z0-9_-]{1,128}$/u;
/** Unknown identity is live/uncertain, never grounds to steal a lock. */
export function ownerAlive(owner) {
    try {
        process.kill(owner.pid, 0);
    }
    catch (e) {
        return e.code !== 'ESRCH';
    }
    if (owner.pidStartedAt) {
        const current = processStartIdentity(owner.pid);
        if (current && current !== owner.pidStartedAt)
            return false;
    }
    return true;
}
function parseOwner(raw, legacy = false) {
    try {
        const v = JSON.parse(raw);
        const token = v.token ?? (legacy ? 'legacy-operation' : null);
        const at = v.startedAt ?? (legacy ? v.at : null);
        if (!Number.isSafeInteger(v.pid) || v.pid < 1 || typeof token !== 'string' || !validToken.test(token) || typeof at !== 'number' || !Number.isFinite(at))
            return null;
        return { pid: v.pid, token, startedAt: at, pidStartedAt: typeof v.pidStartedAt === 'string' ? v.pidStartedAt : null };
    }
    catch {
        return null;
    }
}
export async function readOwner(path) {
    try {
        const s = await lstat(path);
        if (s.isFile())
            return parseOwner(await readFile(path, 'utf8'), true);
        if (!s.isDirectory())
            return null;
        const names = await readdir(path);
        if (names.length !== 1 || !validToken.test(names[0]))
            return null;
        const owner = parseOwner(await readFile(join(path, names[0]), 'utf8'));
        return owner?.token === names[0] ? owner : null;
    }
    catch (e) {
        if (missing(e) || ['ENOTDIR', 'EISDIR'].includes(e.code ?? ''))
            return null;
        throw e;
    }
}
/** Owner generations are published as complete nonempty directories. A stale
 * reclaimer unlinks ONLY the generation's unique filename and rmdir removes
 * ONLY an empty directory. A newer nonempty generation cannot be removed. */
async function removeGeneration(path, token) {
    if (!validToken.test(token))
        throw new Error('invalid lock token');
    try {
        await unlink(join(path, token));
    }
    catch (e) {
        const code = e.code;
        if (!missing(e) && !['ENOTDIR', 'EPERM', 'EACCES'].includes(code ?? ''))
            throw e;
    }
    try {
        await rmdir(path);
    }
    catch (e) {
        if (!missing(e) && !occupied(e))
            throw e;
    }
}
async function publish(path, owner) {
    const temp = `${path}.tmp-${owner.token}`;
    await mkdir(temp, { mode: 0o700 });
    try {
        await writeFile(join(temp, owner.token), JSON.stringify(owner), { flag: 'wx', mode: 0o600, flush: true });
        // Windows rename may replace an existing empty regular file. Never publish
        // over any pre-existing lock path; partial legacy files stay fail-closed.
        try {
            await lstat(path);
            return false;
        }
        catch (e) {
            if (!missing(e))
                throw e;
        }
        try {
            await rename(temp, path);
            return true;
        }
        catch (e) {
            if (occupied(e))
                return false;
            throw e;
        }
    }
    finally {
        await rm(temp, { recursive: true, force: true });
    }
}
/** Compatibility with a previous version's complete regular-file lock.
 * Serialize legacy-file recovery separately; unknown/partial legacy locks
 * are intentionally fail-closed. Stop old hosts before upgrading. */
async function reclaimLegacy(path, token) {
    const guardPath = `${path}.legacy-recovery`;
    const guard = await acquireOwnerLock(guardPath, false);
    if (!guard)
        return false;
    try {
        const s = await lstat(path).catch(e => { if (missing(e))
            return null; throw e; });
        if (!s?.isFile())
            return false;
        const current = await readOwner(path);
        if (!current || current.token !== token || ownerAlive(current))
            return false;
        await unlink(path);
        return true;
    }
    finally {
        await releaseOwnerLock(guardPath, guard.token);
    }
}
export async function acquireOwnerLock(path, allowLegacy = true, now = Date.now()) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const owner = { pid: process.pid, token: randomUUID(), startedAt: now, pidStartedAt: processStartIdentity(process.pid) };
    for (let i = 0; i < 8; i++) {
        const before = await lstat(path).catch(e => { if (missing(e))
            return null; throw e; });
        if (!before) {
            if (await publish(path, owner))
                return owner;
            continue;
        }
        const s = before;
        const current = await readOwner(path);
        if (!current) {
            // Empty directory can only be left by an interrupted release; publish
            // will replace it atomically. Malformed/partial files stay fail-closed.
            if (s.isDirectory() && (await readdir(path).catch(() => ['unknown'])).length === 0) {
                // rmdir cannot remove an atomically published nonempty generation.
                try {
                    await rmdir(path);
                }
                catch (e) {
                    if (!missing(e) && !occupied(e))
                        throw e;
                }
                continue;
            }
            return null;
        }
        if (ownerAlive(current))
            return null;
        if (s.isDirectory())
            await removeGeneration(path, current.token);
        else if (allowLegacy && s.isFile()) {
            if (!await reclaimLegacy(path, current.token))
                return null;
        }
        else
            return null;
    }
    return null;
}
/** Only the actual owner releases its live generation. Dead legacy files can
 * be recovered; a different token or ambiguous identity is never removed. */
export async function releaseOwnerLock(path, token) {
    const owner = await readOwner(path);
    if (!owner || owner.token !== token)
        return false;
    if (owner.pid !== process.pid && ownerAlive(owner))
        return false;
    const s = await lstat(path).catch(e => { if (missing(e))
        return null; throw e; });
    if (s?.isDirectory()) {
        await removeGeneration(path, token);
        return true;
    }
    if (s?.isFile() && !ownerAlive(owner))
        return reclaimLegacy(path, token);
    return false;
}
