import { createHash } from "node:crypto";
import { validateServerPath } from "./layout.js";
const HASH_PATTERN = /^[0-9a-f]{64}$/u;
export function hashContent(bytes) {
    return createHash("sha256").update(bytes).digest("hex");
}
function invalid(field) {
    throw new Error(`manifest: invalid ${field}`);
}
function assertEntry(path, entry) {
    if (typeof path !== "string" || !validateServerPath(path).ok)
        invalid("path");
    if (typeof entry !== "object" || entry === null || Array.isArray(entry))
        invalid("entry");
    const candidate = entry;
    if (typeof candidate.version !== "number" || !Number.isSafeInteger(candidate.version) || candidate.version < 1) {
        invalid("version");
    }
    if (typeof candidate.hash !== "string" || !HASH_PATTERN.test(candidate.hash))
        invalid("hash");
}
function assertManifest(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        invalid("object");
    const candidate = value;
    if (candidate.schemaVersion !== 1)
        invalid("schemaVersion");
    if (!Number.isSafeInteger(candidate.cursor) || candidate.cursor < 0)
        invalid("cursor");
    if (typeof candidate.entries !== "object" || candidate.entries === null || Array.isArray(candidate.entries)) {
        invalid("entries");
    }
    for (const [path, entry] of Object.entries(candidate.entries)) {
        assertEntry(path, entry);
    }
}
function orderedManifest(manifest) {
    assertManifest(manifest);
    const pairs = [];
    for (const path of Object.keys(manifest.entries).sort()) {
        const entry = manifest.entries[path];
        pairs.push([path, { version: entry.version, hash: entry.hash }]);
    }
    return { schemaVersion: 1, cursor: manifest.cursor, entries: Object.fromEntries(pairs) };
}
export function parseManifest(text) {
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        throw new Error("manifest: invalid json");
    }
    assertManifest(value);
    return orderedManifest(value);
}
export function serializeManifest(manifest) {
    return `${JSON.stringify(orderedManifest(manifest), null, 2)}\n`;
}
export function classifyLocal(entry, localHash) {
    if (entry === undefined) {
        if (localHash === null)
            throw new Error("classifyLocal requires an entry or a local hash");
        return "new";
    }
    if (localHash === null)
        return "missing";
    return localHash === entry.hash ? "unchanged" : "modified";
}
export function setEntry(manifest, path, entry) {
    assertManifest(manifest);
    assertEntry(path, entry);
    return {
        schemaVersion: 1,
        cursor: manifest.cursor,
        entries: { ...manifest.entries, [path]: { ...entry } },
    };
}
export function removeEntry(manifest, path) {
    assertManifest(manifest);
    if (!validateServerPath(path).ok)
        invalid("path");
    const entries = { ...manifest.entries };
    delete entries[path];
    return { schemaVersion: 1, cursor: manifest.cursor, entries };
}
