import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { codexStateRoot, validateDeviceBinding, withStateLock } from "./device-state.js";
import { readJsonFile, writeJsonFile } from "./paths.js";
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/u;
export function registryPath(env = process.env) {
    return join(codexStateRoot(env), "sync-registry.json");
}
function emptyRegistry() {
    return { schemaVersion: 1, clientId: `vibe-${randomUUID()}`, workspaces: {} };
}
function normalizeRegistry(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
        return emptyRegistry();
    const obj = raw;
    const clientId = typeof obj.clientId === "string" && CLIENT_ID_RE.test(obj.clientId)
        ? obj.clientId
        : `vibe-${randomUUID()}`;
    const workspaces = {};
    if (obj.workspaces && typeof obj.workspaces === "object" && !Array.isArray(obj.workspaces)) {
        for (const [key, value] of Object.entries(obj.workspaces)) {
            if (!value || typeof value !== "object" || Array.isArray(value))
                continue;
            const item = value;
            if (typeof item.root !== "string" || !item.root.trim())
                continue;
            try {
                const binding = validateDeviceBinding({
                    workspaceId: item.workspaceId,
                    workspaceType: item.workspaceType,
                    serverUrl: item.serverUrl,
                });
                workspaces[key] = {
                    root: item.root,
                    workspaceId: binding.workspaceId,
                    workspaceType: binding.workspaceType,
                    serverUrl: binding.serverUrl,
                    enabled: item.enabled !== false,
                    registeredAt: typeof item.registeredAt === "number" ? item.registeredAt : Date.now(),
                    updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now(),
                };
            }
            catch {
                // Ignore malformed registry entries rather than failing other workspaces.
            }
        }
    }
    return { schemaVersion: 1, clientId, workspaces };
}
export async function loadRegistry(env = process.env) {
    const raw = await readJsonFile(registryPath(env)).catch(() => null);
    return normalizeRegistry(raw);
}
async function withRegistryLock(env, work) {
    const root = codexStateRoot(env);
    let last;
    for (let attempt = 0; attempt < 20; attempt++) {
        try {
            return await withStateLock(root, work);
        }
        catch (error) {
            last = error;
            if (!(error instanceof Error) || !/sync busy/iu.test(error.message))
                throw error;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    }
    throw last instanceof Error ? last : new Error("sync busy");
}
export async function ensureClientId(env = process.env) {
    const existing = await readJsonFile(registryPath(env)).catch(() => null);
    if (existing && typeof existing.clientId === "string" && CLIENT_ID_RE.test(existing.clientId)) {
        return existing.clientId;
    }
    return withRegistryLock(env, async () => {
        const current = await loadRegistry(env);
        await writeJsonFile(registryPath(env), current);
        return current.clientId;
    });
}
export async function registerWorkspace(root, binding, env = process.env, now = Date.now()) {
    const canonical = await realpath(root).catch(() => root);
    const valid = validateDeviceBinding(binding);
    return withRegistryLock(env, async () => {
        const registry = await loadRegistry(env);
        const prior = registry.workspaces[canonical];
        const entry = {
            root: canonical,
            workspaceId: valid.workspaceId,
            workspaceType: valid.workspaceType,
            serverUrl: valid.serverUrl,
            enabled: true,
            registeredAt: prior?.registeredAt ?? now,
            updatedAt: now,
        };
        registry.workspaces[canonical] = entry;
        await writeJsonFile(registryPath(env), registry);
        return entry;
    });
}
export async function unregisterWorkspace(root, env = process.env) {
    const canonical = await realpath(root).catch(() => root);
    return withRegistryLock(env, async () => {
        const registry = await loadRegistry(env);
        const existed = Object.hasOwn(registry.workspaces, canonical) || Object.hasOwn(registry.workspaces, root);
        delete registry.workspaces[canonical];
        delete registry.workspaces[root];
        if (existed)
            await writeJsonFile(registryPath(env), registry);
        return existed;
    });
}
export async function listRegisteredWorkspaces(env = process.env) {
    const registry = await loadRegistry(env);
    return Object.values(registry.workspaces).filter(entry => entry.enabled);
}
