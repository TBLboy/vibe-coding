import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { SafeFiles } from "./files.js";
import { decodeText, pathsCollide, MAX_ASSET_BYTES, MAX_DOCUMENT_BYTES } from "../../shared/team-contracts/limits.js";
import { PROJECT_SKILL_ROOT, validateSyncPath } from "../../shared/team-contracts/layout.js";
export const MAX_SYNC_BYTES = MAX_DOCUMENT_BYTES;
const ASSET_ROOT = '.vibe/docs/';
const absolute = (root, rel) => join(root, ...rel.split('/'));
const missing = (error) => error?.code === 'ENOENT';
export function assertNoSyncPathCollisions(paths) {
    const sorted = [...paths].sort();
    for (let i = 0; i < sorted.length; i++) {
        for (let j = i + 1; j < sorted.length; j++) {
            if (pathsCollide(sorted[i], sorted[j]))
                throw new Error("case collision in local sync paths");
        }
    }
}
/** Sync scope: AGENTS.md, every regular file under .vibe/ except .vibe/.sync/, and every regular file under the host-neutral project Skill root. */
export async function scanSyncFiles(root, check = () => { }) {
    const documents = [], assets = [], warnings = [];
    const files = new SafeFiles(root);
    const consider = async (rel) => {
        if (rel.split('/').at(-1).startsWith('.tmp-'))
            return;
        if (!validateSyncPath(rel).ok) {
            warnings.push(`skipped (invalid path): ${rel}`);
            return;
        }
        let size;
        try {
            const s = await lstat(absolute(root, rel));
            if (s.isSymbolicLink()) {
                warnings.push(`skipped (symlink): ${rel}`);
                return;
            }
            if (!s.isFile()) {
                warnings.push(`skipped (not regular): ${rel}`);
                return;
            }
            size = s.size;
        }
        catch (error) {
            if (missing(error))
                return;
            throw error;
        }
        const assetScope = rel.startsWith(ASSET_ROOT);
        if (!assetScope && size > MAX_DOCUMENT_BYTES) {
            warnings.push(`skipped (over 1 MiB): ${rel}`);
            return;
        }
        if (assetScope && size > MAX_ASSET_BYTES) {
            warnings.push(`skipped (over 50 MB): ${rel}`);
            return;
        }
        if (size > MAX_DOCUMENT_BYTES) {
            if (assetScope)
                await addAsset(rel, size);
            return;
        }
        let bytes;
        try {
            bytes = await files.read(rel);
        }
        catch {
            warnings.push(`skipped (unsafe filesystem path): ${rel}`);
            return;
        }
        if (bytes === null)
            return;
        try {
            decodeText(bytes);
        }
        catch {
            if (assetScope)
                await addAsset(rel, size);
            else
                warnings.push(`skipped (not UTF-8 text): ${rel}`);
            return;
        }
        documents.push(rel);
    };
    const addAsset = async (path, size) => {
        try {
            await files.path(path);
        }
        catch {
            warnings.push(`skipped (unsafe filesystem path): ${path}`);
            return;
        }
        assets.push({ path, size });
    };
    const walk = async (rel) => {
        check();
        let entries;
        try {
            const s = await lstat(absolute(root, rel));
            if (!s.isDirectory() || s.isSymbolicLink()) {
                warnings.push(`skipped (not regular directory): ${rel}`);
                return;
            }
            entries = await readdir(absolute(root, rel), { withFileTypes: true });
        }
        catch (error) {
            if (missing(error))
                return;
            throw error;
        }
        for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
            const child = `${rel}/${entry.name}`;
            if (entry.name.startsWith('.tmp-'))
                continue;
            if (child.toLowerCase() === '.vibe/.sync')
                continue;
            if (!validateSyncPath(child).ok) {
                warnings.push(`skipped (invalid path): ${child}`);
                continue;
            }
            if (entry.isSymbolicLink()) {
                warnings.push(`skipped (symlink): ${child}`);
                continue;
            }
            if (entry.isDirectory())
                await walk(child);
            else
                await consider(child);
        }
    };
    await consider('AGENTS.md');
    await walk('.vibe');
    await walk(PROJECT_SKILL_ROOT);
    documents.sort();
    assets.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const all = [...documents, ...assets.map((asset) => asset.path)];
    assertNoSyncPathCollisions(all);
    const result = { documents, assets, warnings };
    Object.defineProperty(result, 'files', { value: documents, enumerable: false });
    return result;
}
