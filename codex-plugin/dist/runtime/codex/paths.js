import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { MAX_DOCUMENT_BYTES, validText, decodeText } from "../../shared/team-contracts/limits.js";
import { validateServerPath } from "../../shared/team-contracts/layout.js";
import { VibeCliError } from "./errors.js";
export function sha256(value) {
    return createHash("sha256").update(value).digest("hex");
}
export function jsonText(value) {
    return `${JSON.stringify(value, null, 2)}\n`;
}
export function assertPublicAssetText(text, label = "public asset") {
    if (typeof text !== "string" || !validText(text)) {
        throw new VibeCliError("INVALID_ENCODING", `${label} must be valid UTF-8 text`);
    }
    if (text.charCodeAt(0) === 0xfeff) {
        throw new VibeCliError("INVALID_ENCODING", `${label} must not contain a UTF-8 BOM`);
    }
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > MAX_DOCUMENT_BYTES) {
        throw new VibeCliError("ASSET_TOO_LARGE", `${label} exceeds the 1 MiB shared-asset limit (${bytes} bytes)`);
    }
}
export function assertSafeRelativePath(path, label = "path") {
    if (typeof path !== "string" || !path.trim() || isAbsolute(path) || path.includes("\\")) {
        throw new VibeCliError("UNSAFE_PATH", `${label} must be a non-empty safe relative path`);
    }
    if (!validateServerPath(path).ok || path.split("/").some((segment) => segment.toLowerCase() === ".git" || /[<>:"|?*]/u.test(segment))) {
        throw new VibeCliError("UNSAFE_PATH", `${label} contains an unsafe segment`);
    }
}
export function assertSafeId(value, label = "taskId") {
    if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(value)) {
        throw new VibeCliError("INVALID_INPUT", `${label} must use 1-128 letters, digits, hyphens or underscores`);
    }
}
export async function canonicalPath(path) {
    if (typeof path !== "string" || !path.trim())
        throw new VibeCliError("INVALID_INPUT", "workspaceRoot is required");
    try {
        return await realpath(resolve(path));
    }
    catch {
        throw new VibeCliError("PROJECT_NOT_FOUND", `Workspace root does not exist: ${path}`, 4);
    }
}
export function isWithin(base, target) {
    const rel = relative(base, target);
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
export async function exists(path) {
    try {
        await lstat(path);
        return true;
    }
    catch (error) {
        if (error.code === "ENOENT")
            return false;
        throw error;
    }
}
export async function assertNoSymlinkComponents(path) {
    let current = resolve(path);
    for (;;) {
        try {
            if ((await lstat(current)).isSymbolicLink()) {
                throw new VibeCliError("UNSAFE_PATH", `Refusing to use a symbolic-link path component: ${current}`);
            }
        }
        catch (error) {
            if (error instanceof VibeCliError)
                throw error;
            if (error.code !== "ENOENT")
                throw error;
        }
        const parent = dirname(current);
        if (parent === current)
            return;
        current = parent;
    }
}
export async function fileDigest(path) {
    await assertNoSymlinkComponents(path);
    if (!(await lstat(path)).isFile())
        throw new VibeCliError("UNSAFE_PATH", "Expected a regular file");
    return sha256(await readFile(path));
}
export async function readJsonSnapshot(path) {
    await assertNoSymlinkComponents(path);
    let bytes;
    try {
        const stat = await lstat(path);
        if (!stat.isFile())
            throw new VibeCliError("UNSAFE_PATH", "Expected a regular JSON file");
        if (stat.size > MAX_DOCUMENT_BYTES)
            throw new VibeCliError("ASSET_TOO_LARGE", "JSON file exceeds the 1 MiB shared-asset limit");
        bytes = await readFile(path);
    }
    catch (error) {
        if (error instanceof VibeCliError)
            throw error;
        if (error.code === "ENOENT") {
            throw new VibeCliError("TASK_NOT_FOUND", `File not found: ${path}`, 2);
        }
        throw new VibeCliError("HOST_UNAVAILABLE", `Unable to read file: ${path}`, 4);
    }
    try {
        if (bytes.length > MAX_DOCUMENT_BYTES)
            throw new Error("JSON too large");
        const text = decodeText(bytes);
        return { value: JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text), digest: sha256(bytes) };
    }
    catch {
        throw new VibeCliError("TASK_INVALID", `Invalid UTF-8 JSON: ${path}`, 2);
    }
}
export async function readJsonFile(path) {
    return (await readJsonSnapshot(path)).value;
}
async function writeTemp(path, text) {
    assertPublicAssetText(text, `Write target ${path}`);
    await assertNoSymlinkComponents(path);
    await mkdir(dirname(path), { recursive: true });
    await assertNoSymlinkComponents(path);
    const temp = resolve(dirname(path), `.tmp-${randomUUID()}`);
    await writeFile(temp, text, { encoding: "utf8", flag: "wx", mode: 0o600 });
    return temp;
}
export async function createTextFile(path, text) {
    if (await exists(path))
        throw new VibeCliError("EXISTING_ASSET_CONFLICT", `Refusing to overwrite ${path}`, 2);
    const temp = await writeTemp(path, text);
    try {
        // Atomic no-clobber publication (same-directory hard link).
        await link(temp, path);
        await unlink(temp).catch(() => undefined);
    }
    catch (error) {
        await unlink(temp).catch(() => undefined);
        if (error.code === "EEXIST")
            throw new VibeCliError("EXISTING_ASSET_CONFLICT", `Refusing to overwrite ${path}`, 2);
        throw error;
    }
}
export async function createJsonFile(path, value) {
    await createTextFile(path, jsonText(value));
}
export async function replaceTextFile(path, text, expectedDigest) {
    if (!await exists(path))
        throw new VibeCliError("TASK_NOT_FOUND", `File not found: ${path}`, 2);
    const temp = await writeTemp(path, text);
    try {
        if (expectedDigest !== undefined) {
            const currentDigest = await fileDigest(path);
            if (currentDigest !== expectedDigest) {
                throw new VibeCliError("CONCURRENT_MODIFICATION", `File changed since it was read: ${path}`, 3);
            }
        }
        await rename(temp, path);
    }
    catch (error) {
        await unlink(temp).catch(() => undefined);
        throw error;
    }
    return sha256(text);
}
export async function replaceJsonFile(path, value, expectedDigest) {
    const text = jsonText(value);
    return replaceTextFile(path, text, expectedDigest);
}
