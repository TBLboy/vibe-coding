import { lstat, mkdir, readdir, writeFile, rename, unlink, realpath, open, link } from "node:fs/promises";
import { resolve, sep, dirname } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { validateServerPath } from "../../shared/team-contracts/layout.js";
import { hashContent } from "../../shared/team-contracts/manifest.js";
import { MAX_ASSET_BYTES, MAX_DOCUMENT_BYTES } from "../../shared/team-contracts/limits.js";
export const missing = (error) => error?.code === "ENOENT";
export const artifact = (path) => /(?:\.conflict-|\.tmp-|\.copy(?:\.|$)|[ -]copy(?:[ .(/-]|$)|\(copy(?: \d+)?\)|副本)/iu.test(path);
function utf8Prefix(name, maxBytes) {
    let prefix = "", bytes = 0;
    for (const point of name) {
        const size = Buffer.byteLength(point);
        if (bytes + size > maxBytes)
            break;
        prefix += point;
        bytes += size;
    }
    return prefix;
}
export class SafeFiles {
    root;
    constructor(root) { this.root = root; }
    async path(relative, create = false) {
        if (!validateServerPath(relative).ok)
            throw new Error("unsafe path");
        const root = await realpath(this.root), target = resolve(root, relative);
        if (!target.startsWith(root + sep))
            throw new Error("unsafe path");
        let parent = root;
        const parts = relative.split("/");
        for (let i = 0; i < parts.length; i++) {
            const name = parts[i], candidate = resolve(parent, name), last = i === parts.length - 1;
            const names = await readdir(parent);
            if (names.some(n => n !== name && n.toLowerCase() === name.toLowerCase()))
                throw new Error("case collision");
            try {
                const s = await lstat(candidate);
                if (s.isSymbolicLink() || (!last && !s.isDirectory()) || (last && !s.isFile()))
                    throw new Error("symlink or filesystem collision");
            }
            catch (error) {
                if (!missing(error))
                    throw error;
                if (!last) {
                    if (!create)
                        return target;
                    await mkdir(candidate, { mode: 0o700 });
                }
            }
            parent = candidate;
        }
        return target;
    }
    async stat(relative) {
        try {
            const path = await this.path(relative), info = await lstat(path);
            if (!info.isFile())
                throw new Error("not a regular file");
            return { size: info.size, mtimeMs: info.mtimeMs };
        }
        catch (error) {
            if (missing(error))
                return null;
            throw error;
        }
    }
    async read(relative, limit = MAX_DOCUMENT_BYTES) {
        try {
            const path = await this.path(relative), info = await lstat(path);
            if (relative.startsWith(".vibe/docs/") && info.size > MAX_DOCUMENT_BYTES)
                throw new Error("asset path requires streaming I/O");
            if (info.size > limit)
                throw new Error("local file too large");
            const handle = await open(path, "r");
            try {
                const chunks = [];
                let total = 0;
                for (;;) {
                    const buffer = Buffer.alloc(Math.min(64 * 1024, limit + 1 - total));
                    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
                    if (!bytesRead)
                        break;
                    total += bytesRead;
                    if (total > limit)
                        throw new Error("local file too large");
                    chunks.push(buffer.subarray(0, bytesRead));
                }
                return Buffer.concat(chunks, total);
            }
            finally {
                await handle.close();
            }
        }
        catch (error) {
            if (missing(error))
                return null;
            throw error;
        }
    }
    async hash(relative, options = {}) {
        const max = options.maxBytes ?? MAX_ASSET_BYTES;
        let handle;
        try {
            const path = await this.path(relative);
            handle = await open(path, "r");
        }
        catch (error) {
            if (missing(error))
                return null;
            throw error;
        }
        try {
            const before = await handle.stat();
            if (!before.isFile())
                throw new Error("not a regular file");
            if (before.size > max)
                throw new Error("local file too large");
            const digest = createHash("sha256");
            let total = 0;
            for (;;) {
                options.signal?.throwIfAborted();
                const buffer = Buffer.allocUnsafe(64 * 1024);
                const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
                if (!bytesRead)
                    break;
                total += bytesRead;
                if (total > max)
                    throw new Error("local file too large");
                digest.update(buffer.subarray(0, bytesRead));
            }
            const after = await handle.stat();
            if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || total !== before.size)
                throw new Error("local_changed");
            return { hash: digest.digest("hex"), size: before.size, mtimeMs: before.mtimeMs };
        }
        finally {
            await handle.close();
        }
    }
    async openRead(relative, options = {}) {
        const max = options.maxBytes ?? MAX_ASSET_BYTES;
        let handle;
        try {
            handle = await open(await this.path(relative), "r");
            const info = await handle.stat();
            if (!info.isFile())
                throw new Error("not a regular file");
            if (info.size > max)
                throw new Error("local file too large");
            const stream = handle.createReadStream({ autoClose: true });
            return { stream, size: info.size, mtimeMs: info.mtimeMs };
        }
        catch (error) {
            await handle?.close().catch(() => { });
            if (missing(error))
                return null;
            throw error;
        }
    }
    async writeStream(relative, source, options = {}) {
        const max = options.maxBytes ?? MAX_ASSET_BYTES, target = await this.path(relative, true), tmp = resolve(dirname(target), `.tmp-${randomUUID()}`);
        let handle = await open(tmp, "wx", 0o600), closed = false;
        try {
            const digest = createHash("sha256");
            let total = 0;
            for await (const chunk of source) {
                options.signal?.throwIfAborted();
                if (!(chunk instanceof Uint8Array))
                    throw new Error("invalid stream chunk");
                total += chunk.byteLength;
                if (total > max)
                    throw new Error("local file too large");
                digest.update(chunk);
                let offset = 0;
                while (offset < chunk.byteLength) {
                    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset, null);
                    offset += bytesWritten;
                }
            }
            const hash = digest.digest("hex");
            if (options.expectedSize !== undefined && total !== options.expectedSize)
                throw new Error("size mismatch");
            if (options.expectedHash !== undefined && hash !== options.expectedHash)
                throw new Error("hash mismatch");
            await handle.sync();
            await handle.close();
            closed = true;
            await this.path(relative);
            await rename(tmp, target);
            const info = await lstat(target);
            return { hash, size: total, mtimeMs: info.mtimeMs };
        }
        finally {
            if (!closed)
                await handle.close().catch(() => { });
            await unlink(tmp).catch(error => { if (!missing(error))
                throw error; });
        }
    }
    async copy(from, to, options = {}) {
        const opened = await this.openRead(from, { maxBytes: options.maxBytes });
        if (opened === null)
            return null;
        try {
            return await this.writeStream(to, opened.stream, { expectedHash: options.expectedHash, expectedSize: opened.size, maxBytes: options.maxBytes });
        }
        catch (error) {
            opened.stream.destroy();
            throw error;
        }
    }
    async directory(relative) {
        // The guarded probe creates/validates only its parent directories, no file.
        await this.path(`${relative}/.tmp-${randomUUID()}`, true);
    }
    async write(relative, bytes, expected) {
        const target = await this.path(relative, true), tmp = resolve(dirname(target), `.tmp-${randomUUID()}`);
        try {
            await writeFile(tmp, bytes, { flag: "wx", mode: 0o600, flush: true });
            await this.path(relative);
            if (expected !== undefined) {
                const current = await this.read(relative);
                if ((current === null ? null : hashContent(current)) !== expected)
                    throw new Error("local_changed");
            }
            if (expected === null)
                await link(tmp, target);
            else
                await rename(tmp, target);
        }
        finally {
            await unlink(tmp).catch(error => { if (!missing(error))
                throw error; });
        }
    }
    async remove(relative, expected) {
        try {
            const target = await this.path(relative);
            if (expected !== undefined) {
                const current = await this.hash(relative);
                if (current === null || current.hash !== expected)
                    throw new Error("local_changed");
            }
            await unlink(target);
        }
        catch (error) {
            if (!missing(error))
                throw error;
        }
    }
    async preserve(relative, bytes) {
        const stamp = new Date().toISOString().replace(/[-:]/gu, "").replace(/\.\d{3}Z$/u, "Z");
        const slash = relative.lastIndexOf("/"), parent = relative.slice(0, slash + 1), name = relative.slice(slash + 1);
        for (let i = 0; i < 100; i++) {
            const suffix = `.conflict-${stamp}-${randomBytes(3).toString("hex")}${i ? `-${i}` : ""}`;
            const copy = `${parent}${utf8Prefix(name, 255 - Buffer.byteLength(suffix))}${suffix}`;
            const target = await this.path(copy, true);
            try {
                await writeFile(target, bytes, { flag: "wx", mode: 0o600 });
                return copy;
            }
            catch (error) {
                if (error.code !== "EEXIST")
                    throw error;
            }
        }
        throw new Error("conflict copy collision");
    }
    async scan(relative, check) {
        const output = [];
        const walk = async (dir) => {
            check();
            let names;
            try {
                await this.path(`${dir}/__probe__`);
                names = await readdir(resolve(this.root, dir));
            }
            catch (error) {
                if (missing(error))
                    return;
                throw error;
            }
            for (const name of names.sort()) {
                check();
                const path = `${dir}/${name}`, s = await lstat(resolve(this.root, path));
                if (s.isSymbolicLink())
                    throw new Error("symlink collision");
                if (s.isDirectory())
                    await walk(path);
                else if (s.isFile())
                    output.push(path);
                else
                    throw new Error("filesystem collision");
            }
        };
        await walk(relative);
        return output;
    }
}
const active = new Set();
export async function withProjectLock(root, work) {
    root = await realpath(root);
    if (active.has(root))
        throw new Error("sync busy");
    active.add(root);
    const files = new SafeFiles(root), relative = ".vibe/.sync/lock.json", guard = ".vibe/.sync/lock-claim.json", nonce = randomUUID();
    let acquired = false, guarded = false;
    try {
        const path = await files.path(relative, true);
        try {
            const handle = await open(await files.path(guard, true), "wx", 0o600);
            guarded = true;
            await handle.close();
        }
        catch (error) {
            if (error.code === "EEXIST")
                throw new Error("sync busy: acquisition guard");
            throw error;
        }
        try {
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    const handle = await open(path, "wx", 0o600);
                    acquired = true;
                    try {
                        await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now(), nonce }));
                    }
                    finally {
                        await handle.close();
                    }
                    break;
                }
                catch (error) {
                    if (error.code !== "EEXIST")
                        throw error;
                    let lock;
                    try {
                        lock = JSON.parse((await files.read(relative)).toString());
                    }
                    catch {
                        throw new Error("sync busy: invalid lock");
                    }
                    if (!Number.isSafeInteger(lock.pid) || lock.pid < 1 || typeof lock.at !== "number" || Date.now() - lock.at < 600000)
                        throw new Error("sync busy");
                    try {
                        process.kill(lock.pid, 0);
                        throw new Error("sync busy");
                    }
                    catch (e) {
                        if (e.code !== "ESRCH")
                            throw new Error("sync busy");
                    }
                    await unlink(path);
                }
            }
        }
        finally {
            if (guarded) {
                await files.remove(guard);
                guarded = false;
            }
        }
        if (!acquired)
            throw new Error("sync busy");
        return await work();
    }
    finally {
        try {
            if (acquired) {
                const current = await files.read(relative);
                if (current && JSON.parse(current.toString()).nonce === nonce)
                    await files.remove(relative);
            }
        }
        finally {
            active.delete(root);
        }
    }
}
