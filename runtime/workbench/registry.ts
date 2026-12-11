import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { codexStateRoot, validateDeviceBinding, withStateLock, type DeviceBinding } from "./device-state.ts";
import { readJsonFile, writeJsonFile } from "./paths.ts";

export interface RegistryEntry {
  root: string;
  workspaceId: string;
  workspaceType: string;
  serverUrl: string;
  enabled: boolean;
  registeredAt: number;
  updatedAt: number;
}

export interface SyncRegistry {
  schemaVersion: 1;
  clientId: string;
  workspaces: Record<string, RegistryEntry>;
}

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/u;

export function registryPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(codexStateRoot(env), "sync-registry.json");
}

function emptyRegistry(): SyncRegistry {
  return { schemaVersion: 1, clientId: `vibe-${randomUUID()}`, workspaces: {} };
}

function normalizeRegistry(raw: unknown): SyncRegistry {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyRegistry();
  const obj = raw as Record<string, unknown>;
  const clientId = typeof obj.clientId === "string" && CLIENT_ID_RE.test(obj.clientId)
    ? obj.clientId
    : `vibe-${randomUUID()}`;
  const workspaces: Record<string, RegistryEntry> = {};
  if (obj.workspaces && typeof obj.workspaces === "object" && !Array.isArray(obj.workspaces)) {
    for (const [key, value] of Object.entries(obj.workspaces as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const item = value as Record<string, unknown>;
      if (typeof item.root !== "string" || !item.root.trim()) continue;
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
      } catch {
        // Ignore malformed registry entries rather than failing other workspaces.
      }
    }
  }
  return { schemaVersion: 1, clientId, workspaces };
}

export async function loadRegistry(env: NodeJS.ProcessEnv = process.env): Promise<SyncRegistry> {
  const raw = await readJsonFile<unknown>(registryPath(env)).catch(() => null);
  return normalizeRegistry(raw);
}

async function withRegistryLock<T>(env: NodeJS.ProcessEnv, work: () => Promise<T>): Promise<T> {
  const root = codexStateRoot(env);
  let last: unknown;
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      return await withStateLock(root, work);
    } catch (error) {
      last = error;
      if (!(error instanceof Error) || !/sync busy/iu.test(error.message)) throw error;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  throw last instanceof Error ? last : new Error("sync busy");
}

export async function ensureClientId(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const existing = await readJsonFile<Record<string, unknown>>(registryPath(env)).catch(() => null);
  if (existing && typeof existing.clientId === "string" && CLIENT_ID_RE.test(existing.clientId)) {
    return existing.clientId;
  }
  return withRegistryLock(env, async () => {
    const current = await loadRegistry(env);
    await writeJsonFile(registryPath(env), current);
    return current.clientId;
  });
}

export async function registerWorkspace(
  root: string,
  binding: DeviceBinding,
  env: NodeJS.ProcessEnv = process.env,
  now = Date.now(),
): Promise<RegistryEntry> {
  const canonical = await realpath(root).catch(() => root);
  const valid = validateDeviceBinding(binding);
  return withRegistryLock(env, async () => {
    const registry = await loadRegistry(env);
    const prior = registry.workspaces[canonical];
    const entry: RegistryEntry = {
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

export async function unregisterWorkspace(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const canonical = await realpath(root).catch(() => root);
  return withRegistryLock(env, async () => {
    const registry = await loadRegistry(env);
    const existed = Object.hasOwn(registry.workspaces, canonical) || Object.hasOwn(registry.workspaces, root);
    delete registry.workspaces[canonical];
    delete registry.workspaces[root];
    if (existed) await writeJsonFile(registryPath(env), registry);
    return existed;
  });
}

export async function listRegisteredWorkspaces(env: NodeJS.ProcessEnv = process.env): Promise<RegistryEntry[]> {
  const registry = await loadRegistry(env);
  return Object.values(registry.workspaces).filter(entry => entry.enabled);
}
