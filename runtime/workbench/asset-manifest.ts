import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { validateServerPath } from '../../shared/team-contracts/layout.ts';
import { MAX_ASSET_BYTES } from '../../shared/team-contracts/limits.ts';

export interface AssetManifestEntry {
  version: number;
  hash: string;
  size: number;
  mtimeMs: number;
}

export interface AssetManifest {
  schemaVersion: 1;
  cursor: number;
  entries: Record<string, AssetManifestEntry>;
}
export interface LoadedAssetManifest {
  manifest: AssetManifest;
  warning: string | null;
}

export const ASSET_MANIFEST_FILE = 'asset-manifest.json';
const ASSET_ROOT = '.vibe/docs/';
const HASH_PATTERN = /^[0-9a-f]{64}$/u;

function invalid(field: string): never {
  throw new Error(`asset-manifest: invalid ${field}`);
}

function assertPath(path: unknown): asserts path is string {
  if (typeof path !== 'string' || !path.startsWith(ASSET_ROOT) || !validateServerPath(path).ok) invalid('path');
}

function assertEntry(entry: unknown): asserts entry is AssetManifestEntry {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) invalid('entry');
  const candidate = entry as Record<string, unknown>;
  if (typeof candidate.version !== 'number' || !Number.isSafeInteger(candidate.version) || candidate.version < 1) invalid('version');
  if (typeof candidate.hash !== 'string' || !HASH_PATTERN.test(candidate.hash)) invalid('hash');
  if (typeof candidate.size !== 'number' || !Number.isSafeInteger(candidate.size) || candidate.size < 0 || candidate.size > MAX_ASSET_BYTES) invalid('size');
  if (typeof candidate.mtimeMs !== 'number' || !Number.isFinite(candidate.mtimeMs) || candidate.mtimeMs < 0) invalid('mtimeMs');
}

function assertManifest(value: unknown): asserts value is AssetManifest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid('object');
  const candidate = value as Record<string, unknown>;
  if (candidate.schemaVersion !== 1) invalid('schemaVersion');
  if (typeof candidate.cursor !== 'number' || !Number.isSafeInteger(candidate.cursor) || candidate.cursor < 0) invalid('cursor');
  if (typeof candidate.entries !== 'object' || candidate.entries === null || Array.isArray(candidate.entries)) invalid('entries');
  for (const [path, entry] of Object.entries(candidate.entries as Record<string, unknown>)) {
    assertPath(path);
    assertEntry(entry);
  }
}

function ordered(manifest: AssetManifest): AssetManifest {
  assertManifest(manifest);
  const entries: Record<string, AssetManifestEntry> = {};
  for (const path of Object.keys(manifest.entries).sort()) {
    const entry = manifest.entries[path];
    entries[path] = { version: entry.version, hash: entry.hash, size: entry.size, mtimeMs: entry.mtimeMs };
  }
  return { schemaVersion: 1, cursor: manifest.cursor, entries };
}

export function emptyAssetManifest(): AssetManifest {
  return { schemaVersion: 1, cursor: 0, entries: {} };
}

export function parseAssetManifest(text: string): AssetManifest {
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { throw new Error('asset-manifest: invalid json'); }
  assertManifest(value);
  return ordered(value);
}

export function serializeAssetManifest(manifest: AssetManifest): string {
  return `${JSON.stringify(ordered(manifest), null, 2)}\n`;
}

/** Missing is a normal first run; unreadable or corrupt state falls back to empty without touching project files. */
export async function loadAssetManifest(dir: string): Promise<LoadedAssetManifest> {
  let text: string;
  try { text = await readFile(join(dir, ASSET_MANIFEST_FILE), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { manifest: emptyAssetManifest(), warning: null };
    return { manifest: emptyAssetManifest(), warning: `ignored unreadable ${ASSET_MANIFEST_FILE}` };
  }
  try { return { manifest: parseAssetManifest(text), warning: null }; }
  catch { return { manifest: emptyAssetManifest(), warning: `ignored corrupt ${ASSET_MANIFEST_FILE}` }; }
}

export async function saveAssetManifest(dir: string, manifest: AssetManifest): Promise<void> {
  const body = serializeAssetManifest(manifest), target = join(dir, ASSET_MANIFEST_FILE), tmp = join(dir, `.tmp-${randomUUID()}`);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await writeFile(tmp, body, { flag: 'wx', mode: 0o600, flush: true });
    await rename(tmp, target);
  } finally { await rm(tmp, { force: true }); }
}

export function assetEntry(manifest: AssetManifest, path: string): AssetManifestEntry | undefined {
  assertManifest(manifest);
  assertPath(path);
  return Object.hasOwn(manifest.entries, path) ? manifest.entries[path] : undefined;
}

export function setAssetEntry(manifest: AssetManifest, path: string, entry: AssetManifestEntry): AssetManifest {
  assertManifest(manifest);
  assertPath(path);
  assertEntry(entry);
  return { schemaVersion: 1, cursor: manifest.cursor, entries: { ...manifest.entries, [path]: { ...entry } } };
}

export function removeAssetEntry(manifest: AssetManifest, path: string): AssetManifest {
  assertManifest(manifest);
  assertPath(path);
  const entries = { ...manifest.entries };
  delete entries[path];
  return { schemaVersion: 1, cursor: manifest.cursor, entries };
}
