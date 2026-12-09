import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { SafeFiles } from "./files.js";
import { decodeText, pathsCollide, MAX_DOCUMENT_BYTES } from "../../shared/team-contracts/limits.js";
import { PROJECT_SKILL_ROOT, validateSyncPath } from "../../shared/team-contracts/layout.js";
export const MAX_SYNC_BYTES = MAX_DOCUMENT_BYTES;
const absolute = (root, rel) => join(root, ...rel.split('/'));
const missing = (error) => error?.code === 'ENOENT';
/** Sync scope: AGENTS.md, every regular file under .vibe/ except .vibe/.sync/, and every regular file under the host-neutral project Skill root. Unsyncable files are skipped with a warning; the round never aborts. */
export async function scanSyncFiles(root, check = () => { }) {
    const files = [], warnings = [];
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
        if (size > MAX_SYNC_BYTES) {
            warnings.push(`skipped (over 1 MiB): ${rel}`);
            return;
        }
        let bytes;
        try {
            bytes = await new SafeFiles(root).read(rel);
        }
        catch (e) {
            warnings.push(`skipped (unsafe filesystem path): ${rel}`);
            return;
        }
        if (bytes === null)
            return;
        try {
            decodeText(bytes);
        }
        catch {
            warnings.push(`skipped (not UTF-8 text): ${rel}`);
            return;
        }
        files.push(rel);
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
    files.sort();
    for (const path of files)
        if (files.some(other => pathsCollide(path, other)))
            throw new Error("case collision in local sync paths");
    return { files, warnings };
}
