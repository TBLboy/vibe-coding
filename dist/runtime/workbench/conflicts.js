import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile, link } from 'node:fs/promises';
import { join } from 'node:path';
const idOf = (path) => createHash('sha256').update(path).digest('hex').slice(0, 16);
const dirOf = (state) => join(state, 'conflicts');
const missing = (error) => error?.code === 'ENOENT';
export async function getConflict(state, path) {
    try {
        return JSON.parse(await readFile(join(dirOf(state), idOf(path) + '.json'), 'utf8'));
    }
    catch (error) {
        if (missing(error))
            return null;
        throw error;
    }
}
/** One unresolved conflict per path: the earliest local content is kept, only the cloud side is refreshed. */
export async function recordConflict(state, input, now = new Date()) {
    const existing = await getConflict(state, input.path);
    if (existing && existing.local !== input.local)
        await preserveRecovery(state, input.path, input.local, { baseVersion: input.baseVersion, remoteVersion: input.remoteVersion });
    const next = existing
        ? { ...existing, remote: input.remote, remoteVersion: input.remoteVersion }
        : { ...input, createdAt: now.toISOString() };
    const dir = dirOf(state);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, '.tmp-' + randomUUID());
    try {
        await writeFile(tmp, JSON.stringify(next), { flag: 'wx', mode: 0o600, flush: true });
        await rename(tmp, join(dir, idOf(input.path) + '.json'));
    }
    finally {
        await rm(tmp, { force: true });
    }
    return next;
}
export async function listConflicts(state) {
    let names;
    try {
        names = await readdir(dirOf(state));
    }
    catch (error) {
        if (missing(error))
            return [];
        throw error;
    }
    const out = [];
    for (const name of names) {
        if (!name.endsWith('.json'))
            continue;
        out.push(JSON.parse(await readFile(join(dirOf(state), name), 'utf8')));
    }
    return out.sort((a, b) => (a.createdAt === b.createdAt ? (a.path < b.path ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1));
}
export async function clearConflict(state, path) {
    await rm(join(dirOf(state), idOf(path) + '.json'), { force: true });
}
/** Private recovery; publish a complete, flushed file, deduplicate by path + content/deletion. */
export async function preserveRecovery(state, path, local, versions) {
    const identity = JSON.stringify({ path, local });
    const hash = local === null ? null : createHash('sha256').update(local).digest('hex');
    const body = JSON.stringify({ path, local, hash, ...versions, createdAt: new Date().toISOString() });
    const dir = join(state, 'recoveries'), name = createHash('sha256').update(identity).digest('hex') + '.json';
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const target = join(dir, name), tmp = join(dir, '.tmp-' + randomUUID());
    try {
        await writeFile(tmp, body, { flag: 'wx', mode: 0o600, flush: true });
        try {
            await link(tmp, target);
        }
        catch (e) {
            if (e.code !== 'EEXIST')
                throw e;
            const prior = JSON.parse(await readFile(target, 'utf8'));
            if (prior.path !== path || prior.local !== local || prior.hash !== hash)
                throw new Error('recovery collision');
        }
    }
    finally {
        await rm(tmp, { force: true });
    }
}
