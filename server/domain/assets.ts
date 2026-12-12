import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import { MAX_ASSET_VERSIONS, pathsCollide } from "../../shared/team-contracts/limits.ts";
import { withTransaction, type TeamDatabase } from "../store/sqlite.ts";
import { listBlobFiles, removeBlob, removeStaleTemps } from "../store/blob.ts";
import { validateWorkspacePath } from "./paths.ts";

const ASSET_ROOT = ".vibe/docs/";
const HASH_PATTERN = /^[0-9a-f]{64}$/u;
const MEDIA_TYPE_PATTERN = /^[\x20-\x7E]{1,255}$/u;
const KEPT_CONTENT_VERSIONS = MAX_ASSET_VERSIONS + 1;
const DEFAULT_GC_GRACE_MS = 24 * 60 * 60 * 1000;

export interface AssetRecord {
  id: string;
  workspaceId: string;
  path: string;
  version: number;
  hash: string | null;
  size: number | null;
  mediaType: string | null;
  updatedAt: string;
  deletedAt: string | null;
}

export interface AssetVersionRecord {
  version: number;
  hash: string | null;
  size: number | null;
  mediaType: string | null;
  createdAt: string;
  deletedAt: string | null;
}

export interface AssetVersionInfo {
  version: number;
  op: "upsert" | "delete";
  hash: string | null;
  size: number | null;
  mediaType: string | null;
  at: string;
  seq: number;
}

export interface AssetChangeInfo {
  seq: number;
  path: string;
  op: "upsert" | "delete";
  version: number;
  hash?: string;
  size?: number;
  mediaType?: string;
}

export interface AssetChangeBatch {
  changes: AssetChangeInfo[];
  headSeq: number;
}

export interface WriteAssetInput {
  workspaceId: string;
  path: string;
  expectedVersion: number;
  hash: string;
  size: number;
  mediaType: string;
  originClientId?: string | null;
  now?: string;
}

export interface DeleteAssetInput {
  workspaceId: string;
  path: string;
  expectedVersion: number;
  originClientId?: string | null;
  now?: string;
}

export interface RestoreAssetInput {
  workspaceId: string;
  path: string;
  expectedVersion: number;
  version: number;
  originClientId?: string | null;
  now?: string;
}

export interface AssetWriteResult {
  path: string;
  version: number;
  hash: string | null;
  size: number | null;
  mediaType: string | null;
  seq: number;
}

export class AssetConflictError extends Error {
  readonly code = "conflict";
  readonly currentVersion: number;
  readonly currentHash: string | null;
  readonly currentSize: number | null;
  readonly currentMediaType: string | null;

  constructor(row: AssetRow | undefined) {
    super("asset version conflict");
    this.name = "AssetConflictError";
    this.currentVersion = row?.version ?? 0;
    this.currentHash = row?.content_hash ?? null;
    this.currentSize = row?.size ?? null;
    this.currentMediaType = row?.media_type ?? null;
  }
}

export class PathKindConflictError extends Error {
  readonly code = "path_kind_conflict";
  constructor(message = "path is already used by another asset kind") { super(message); this.name = "PathKindConflictError"; }
}

export class SourcePathConflictError extends Error {
  readonly code = "source_path_conflict";
  constructor(message = "path is used by an active organization source") { super(message); this.name = "SourcePathConflictError"; }
}

export class AssetQuotaError extends Error {
  readonly code = "asset_quota_exceeded";
  readonly quotaBytes: number;
  readonly usedBytes: number;
  readonly assetBytes: number;

  constructor(quotaBytes: number, usedBytes: number, assetBytes: number) {
    super("asset quota exceeded");
    this.name = "AssetQuotaError";
    this.quotaBytes = quotaBytes;
    this.usedBytes = usedBytes;
    this.assetBytes = assetBytes;
  }
}

export class AssetNotFoundError extends Error {
  readonly code = "asset_not_found";
  constructor() { super("asset not found"); this.name = "AssetNotFoundError"; }
}

export class AssetVersionNotFoundError extends Error {
  readonly code = "asset_version_not_found";
  constructor() { super("asset version not found"); this.name = "AssetVersionNotFoundError"; }
}

export class AssetVersionDeletedError extends Error {
  readonly code = "asset_version_deleted";
  constructor() { super("asset version is a tombstone"); this.name = "AssetVersionDeletedError"; }
}

export class AssetBlobCorruptError extends Error {
  readonly code = "asset_blob_corrupt";
  constructor() { super("asset blob metadata is inconsistent"); this.name = "AssetBlobCorruptError"; }
}

export class AssetInvalidCursorError extends Error {
  readonly code = "invalid_cursor";
  constructor(message = "invalid asset cursor") { super(message); this.name = "AssetInvalidCursorError"; }
}

interface AssetRow {
  id: string;
  workspace_id: string;
  path: string;
  version: number;
  content_hash: string | null;
  size: number | null;
  media_type: string | null;
  updated_at: string;
  deleted_at: string | null;
}

type DbLike = TeamDatabase | DatabaseSync;

function databaseOf(value: DbLike): DatabaseSync {
  return value instanceof Object && "db" in value ? value.db : value as DatabaseSync;
}

function transact<T>(value: DbLike, work: (db: DatabaseSync) => T): T {
  return value instanceof Object && "transaction" in value ? value.transaction(work) : withTransaction(value as DatabaseSync, work);
}

function assertHash(hash: string): void {
  if (typeof hash !== "string" || !HASH_PATTERN.test(hash)) throw new Error("invalid asset hash");
}

function assertMediaType(mediaType: string): void {
  if (typeof mediaType !== "string" || !MEDIA_TYPE_PATTERN.test(mediaType)) throw new Error("invalid asset media type");
}

function assertExpectedVersion(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("invalid expectedVersion");
}

function assertVersion(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error("invalid asset version");
}

export function isAssetPath(path: string): boolean {
  return path.length > ASSET_ROOT.length && path.startsWith(ASSET_ROOT) && validateWorkspacePath(path).ok;
}

function assertAssetPath(path: string): void {
  if (!isAssetPath(path)) throw new Error("invalid asset path");
}

function mapAsset(row: AssetRow | undefined): AssetRecord | null {
  if (!row) return null;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    path: row.path,
    version: row.version,
    hash: row.content_hash,
    size: row.size,
    mediaType: row.media_type,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function readAssetRow(db: DatabaseSync, workspaceId: string, path: string): AssetRow | undefined {
  return db.prepare(`
    SELECT id, workspace_id, path, version, content_hash, size, media_type, updated_at, deleted_at
      FROM asset WHERE workspace_id = ? AND path = ?
  `).get(workspaceId, path) as AssetRow | undefined;
}

export function getAsset(value: DbLike, workspaceId: string, path: string): AssetRecord | null {
  assertAssetPath(path);
  return mapAsset(readAssetRow(databaseOf(value), workspaceId, path));
}

function readVersion(db: DatabaseSync, assetId: string, version: number): {
  version: number;
  content_hash: string | null;
  size: number | null;
  media_type: string | null;
  created_at: string;
} | undefined {
  return db.prepare(`
    SELECT version, content_hash, size, media_type, created_at
      FROM asset_version WHERE asset_id = ? AND version = ?
  `).get(assetId, version) as {
    version: number; content_hash: string | null; size: number | null; media_type: string | null; created_at: string;
  } | undefined;
}

export function getAssetVersion(value: DbLike, workspaceId: string, path: string, version: number): AssetVersionRecord | null {
  assertAssetPath(path);
  assertVersion(version);
  const db = databaseOf(value);
  const asset = readAssetRow(db, workspaceId, path);
  if (!asset) return null;
  const row = readVersion(db, asset.id, version);
  if (!row) return null;
  return {
    version: row.version,
    hash: row.content_hash,
    size: row.size,
    mediaType: row.media_type,
    createdAt: row.created_at,
    deletedAt: row.content_hash === null ? row.created_at : null,
  };
}

export function listAssetVersions(value: DbLike, workspaceId: string, path: string): AssetVersionInfo[] | null {
  assertAssetPath(path);
  const db = databaseOf(value);
  const asset = readAssetRow(db, workspaceId, path);
  if (!asset) return null;
  const rows = db.prepare(`
    SELECT v.version, v.content_hash, v.size, v.media_type, v.created_at,
           COALESCE((SELECT MAX(c.seq) FROM asset_change c
                      WHERE c.workspace_id=? AND c.path=? AND c.version=v.version), 0) AS seq
      FROM asset_version v WHERE v.asset_id=? ORDER BY v.version ASC
  `).all(workspaceId, path, asset.id) as Array<{
    version: number; content_hash: string | null; size: number | null; media_type: string | null;
    created_at: string; seq: number;
  }>;
  return rows.map((row) => ({
    version: row.version,
    op: row.content_hash === null ? "delete" : "upsert",
    hash: row.content_hash,
    size: row.size,
    mediaType: row.media_type,
    at: row.created_at,
    seq: row.seq,
  }));
}

export function assetHeadSeq(value: DbLike, workspaceId: string): number {
  return (databaseOf(value).prepare("SELECT seq FROM workspace_asset_seq WHERE workspace_id=?").get(workspaceId) as { seq: number } | undefined)?.seq ?? 0;
}

function versionSeq(db: DatabaseSync, workspaceId: string, path: string, version: number): number {
  return (db.prepare("SELECT COALESCE(MAX(seq),0) AS seq FROM asset_change WHERE workspace_id=? AND path=? AND version=?")
    .get(workspaceId, path, version) as { seq: number }).seq;
}

export function listAssetChanges(value: DbLike, input: { workspaceId: string; since: number; limit?: number }): AssetChangeBatch {
  if (!Number.isSafeInteger(input.since) || input.since < 0) throw new Error("invalid since");
  const limit = input.limit ?? 200;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("invalid limit");
  const db = databaseOf(value);
  const headSeq = assetHeadSeq(db, input.workspaceId);
  if (input.since > headSeq) throw new AssetInvalidCursorError("cursor is ahead of the asset head");
  const rows = db.prepare(`
    SELECT seq, path, op, version, content_hash, size, media_type
      FROM asset_change WHERE workspace_id=? AND seq>? ORDER BY seq ASC LIMIT ?
  `).all(input.workspaceId, input.since, limit) as Array<{
    seq: number; path: string; op: "upsert" | "delete"; version: number;
    content_hash: string | null; size: number | null; media_type: string | null;
  }>;
  for (let index = 0; index < rows.length; index += 1) {
    if (rows[index].seq !== input.since + 1 + index) throw new AssetInvalidCursorError("asset change feed has a gap");
  }
  if (rows.length < limit && (rows.at(-1)?.seq ?? input.since) !== headSeq) {
    throw new AssetInvalidCursorError("asset change feed has a trailing gap");
  }
  const changes = rows.map((row): AssetChangeInfo => {
    const current = readAssetRow(db, input.workspaceId, row.path);
    if (!current) {
      return row.op === "upsert"
        ? { seq: row.seq, path: row.path, op: "upsert", version: row.version, hash: row.content_hash!, size: row.size!, mediaType: row.media_type! }
        : { seq: row.seq, path: row.path, op: "delete", version: row.version };
    }
    const matches = row.op === "upsert"
      ? current.deleted_at === null && current.version === row.version && current.content_hash === row.content_hash
      : current.deleted_at !== null && current.version === row.version;
    if (matches) {
      return row.op === "upsert"
        ? { seq: row.seq, path: row.path, op: "upsert", version: row.version, hash: row.content_hash!, size: row.size!, mediaType: row.media_type! }
        : { seq: row.seq, path: row.path, op: "delete", version: row.version };
    }
    if (current.deleted_at === null) {
      return { seq: row.seq, path: row.path, op: "upsert", version: current.version, hash: current.content_hash!, size: current.size!, mediaType: current.media_type! };
    }
    return { seq: row.seq, path: row.path, op: "delete", version: current.version };
  });
  return { changes, headSeq };
}

function livePaths(db: DatabaseSync, workspaceId: string): { documents: string[]; assets: Array<{ id: string; path: string }> } {
  const documents = (db.prepare("SELECT path FROM document WHERE workspace_id=? AND deleted_at IS NULL").all(workspaceId) as { path: string }[]).map((row) => row.path);
  const assets = db.prepare("SELECT id,path FROM asset WHERE workspace_id=? AND deleted_at IS NULL").all(workspaceId) as Array<{ id: string; path: string }>;
  return { documents, assets };
}

function assertNoPathConflict(db: DatabaseSync, workspaceId: string, path: string, assetId: string | undefined): void {
  const live = livePaths(db, workspaceId);
  if (live.documents.some((candidate) => candidate === path || pathsCollide(candidate, path))) {
    throw new PathKindConflictError();
  }
  if (live.assets.some((candidate) => candidate.id !== assetId && (candidate.path === path || pathsCollide(candidate.path, path)))) {
    throw new PathKindConflictError();
  }
  const sources = db.prepare("SELECT workspace_path FROM org_source WHERE workspace_id=? AND detached_at IS NULL").all(workspaceId) as { workspace_path: string }[];
  if (sources.some((source) => source.workspace_path === path || pathsCollide(source.workspace_path, path))) {
    throw new SourcePathConflictError();
  }
}

interface ContentVersion { version: number; hash: string; size: number; }

function contentVersionsFor(db: DatabaseSync, assetId: string): ContentVersion[] {
  const rows = db.prepare("SELECT version, content_hash, size FROM asset_version WHERE asset_id=? AND content_hash IS NOT NULL")
    .all(assetId) as Array<{ version: number; content_hash: string; size: number }>;
  return rows.map((row) => ({ version: row.version, hash: row.content_hash, size: row.size }));
}

function projectedUsedBytes(db: DatabaseSync, workspaceId: string, assetId: string | undefined, newVersion: number, newHash: string, newSize: number): number {
  const rows = db.prepare(`
    SELECT a.id AS asset_id, av.version, av.content_hash, av.size
      FROM asset a JOIN asset_version av ON av.asset_id=a.id
     WHERE a.workspace_id=? AND a.deleted_at IS NULL AND av.content_hash IS NOT NULL
  `).all(workspaceId) as Array<{ asset_id: string; version: number; content_hash: string; size: number }>;
  const byAsset = new Map<string, ContentVersion[]>();
  for (const row of rows) {
    const list = byAsset.get(row.asset_id) ?? [];
    list.push({ version: row.version, hash: row.content_hash, size: row.size });
    byAsset.set(row.asset_id, list);
  }
  if (assetId !== undefined) {
    const list = byAsset.get(assetId) ?? [];
    list.push({ version: newVersion, hash: newHash, size: newSize });
    byAsset.set(assetId, list);
  } else {
    byAsset.set("new", [{ version: newVersion, hash: newHash, size: newSize }]);
  }
  const sizes = new Map<string, number>();
  for (const list of byAsset.values()) {
    for (const item of list.sort((a, b) => b.version - a.version).slice(0, KEPT_CONTENT_VERSIONS)) {
      sizes.set(item.hash, Math.max(sizes.get(item.hash) ?? 0, item.size));
    }
  }
  let total = 0;
  for (const size of sizes.values()) total += size;
  return total;
}

export function assetUsedBytes(value: DbLike, workspaceId: string): number {
  const rows = databaseOf(value).prepare(`
    SELECT av.content_hash AS hash, MAX(av.size) AS size
      FROM asset a JOIN asset_version av ON av.asset_id=a.id
     WHERE a.workspace_id=? AND a.deleted_at IS NULL AND av.content_hash IS NOT NULL
     GROUP BY av.content_hash
  `).all(workspaceId) as Array<{ hash: string; size: number }>;
  return rows.reduce((total, row) => total + row.size, 0);
}

function assertQuota(db: DatabaseSync, workspaceId: string, assetId: string | undefined, version: number, hash: string, size: number): void {
  const workspace = db.prepare("SELECT asset_quota_bytes FROM workspace WHERE id=?").get(workspaceId) as { asset_quota_bytes: number } | undefined;
  if (!workspace) throw new Error("workspace not found");
  const used = projectedUsedBytes(db, workspaceId, assetId, version, hash, size);
  if (used > workspace.asset_quota_bytes) throw new AssetQuotaError(workspace.asset_quota_bytes, used, size);
}

function ensureBlobRow(db: DatabaseSync, hash: string, size: number, now: string): void {
  const existing = db.prepare("SELECT size FROM asset_blob WHERE hash=?").get(hash) as { size: number } | undefined;
  if (existing) {
    if (existing.size !== size) throw new AssetBlobCorruptError();
    return;
  }
  db.prepare("INSERT INTO asset_blob (hash,size,created_at) VALUES (?,?,?)").run(hash, size, now);
}

function nextAssetSeq(db: DatabaseSync, workspaceId: string): number {
  db.prepare("INSERT OR IGNORE INTO workspace_asset_seq (workspace_id,seq) VALUES (?,0)").run(workspaceId);
  db.prepare("UPDATE workspace_asset_seq SET seq=seq+1 WHERE workspace_id=?").run(workspaceId);
  const row = db.prepare("SELECT seq FROM workspace_asset_seq WHERE workspace_id=?").get(workspaceId) as { seq: number };
  if (!Number.isSafeInteger(row.seq)) throw new Error("asset sequence exhausted");
  return row.seq;
}

function insertChange(db: DatabaseSync, input: {
  workspaceId: string; seq: number; path: string; op: "upsert" | "delete"; version: number;
  hash: string | null; size: number | null; mediaType: string | null; originClientId: string | null; now: string;
}): void {
  db.prepare(`
    INSERT INTO asset_change (workspace_id,seq,path,op,version,content_hash,size,media_type,origin_client_id,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `).run(input.workspaceId, input.seq, input.path, input.op, input.version, input.hash, input.size, input.mediaType, input.originClientId, input.now);
}

function pruneContentVersions(db: DatabaseSync, assetId: string): void {
  db.prepare(`
    DELETE FROM asset_version
     WHERE asset_id = ?
       AND content_hash IS NOT NULL
       AND version NOT IN (
         SELECT version FROM asset_version
          WHERE asset_id = ? AND content_hash IS NOT NULL
          ORDER BY version DESC LIMIT ?
       )
  `).run(assetId, assetId, KEPT_CONTENT_VERSIONS);
}

export function writeAsset(value: DbLike, input: WriteAssetInput): AssetWriteResult {
  assertAssetPath(input.path);
  assertHash(input.hash);
  assertMediaType(input.mediaType);
  assertExpectedVersion(input.expectedVersion);
  if (!Number.isSafeInteger(input.size) || input.size < 0) throw new Error("invalid asset size");
  const now = input.now ?? new Date().toISOString();
  const origin = input.originClientId ?? null;

  return transact(value, (db) => {
    const existing = readAssetRow(db, input.workspaceId, input.path);
    assertNoPathConflict(db, input.workspaceId, input.path, existing?.deleted_at === null ? existing.id : undefined);

    if (!existing) {
      if (input.expectedVersion !== 0) throw new AssetConflictError(undefined);
    } else if (existing.deleted_at === null) {
      if (input.expectedVersion !== existing.version) throw new AssetConflictError(existing);
      if (existing.content_hash === input.hash) {
        if (existing.size !== input.size) throw new AssetBlobCorruptError();
        return { path: input.path, version: existing.version, hash: existing.content_hash, size: existing.size, mediaType: existing.media_type, seq: versionSeq(db, input.workspaceId, input.path, existing.version) };
      }
    } else if (input.expectedVersion !== 0 && input.expectedVersion !== existing.version) {
      throw new AssetConflictError(existing);
    }

    const version = (existing?.version ?? 0) + 1;
    const assetId = existing?.id ?? randomUUID();
    assertQuota(db, input.workspaceId, existing?.id, version, input.hash, input.size);
    ensureBlobRow(db, input.hash, input.size, now);

    if (!existing) {
      db.prepare(`
        INSERT INTO asset (id,workspace_id,path,version,content_hash,size,media_type,updated_at,deleted_at)
        VALUES (?,?,?,?,?,?,?,?,NULL)
      `).run(assetId, input.workspaceId, input.path, version, input.hash, input.size, input.mediaType, now);
    } else {
      db.prepare(`
        UPDATE asset SET version=?, content_hash=?, size=?, media_type=?, updated_at=?, deleted_at=NULL WHERE id=?
      `).run(version, input.hash, input.size, input.mediaType, now, assetId);
    }
    db.prepare(`
      INSERT INTO asset_version (asset_id,version,content_hash,size,media_type,created_at)
      VALUES (?,?,?,?,?,?)
    `).run(assetId, version, input.hash, input.size, input.mediaType, now);
    pruneContentVersions(db, assetId);
    const seq = nextAssetSeq(db, input.workspaceId);
    insertChange(db, { workspaceId: input.workspaceId, seq, path: input.path, op: "upsert", version, hash: input.hash, size: input.size, mediaType: input.mediaType, originClientId: origin, now });
    return { path: input.path, version, hash: input.hash, size: input.size, mediaType: input.mediaType, seq };
  });
}

export function deleteAsset(value: DbLike, input: DeleteAssetInput): AssetWriteResult {
  assertAssetPath(input.path);
  assertExpectedVersion(input.expectedVersion);
  const now = input.now ?? new Date().toISOString();
  const origin = input.originClientId ?? null;

  return transact(value, (db) => {
    const existing = readAssetRow(db, input.workspaceId, input.path);
    if (!existing || existing.deleted_at !== null) throw new AssetNotFoundError();
    if (existing.version !== input.expectedVersion) throw new AssetConflictError(existing);
    const version = existing.version + 1;
    db.prepare(`
      INSERT INTO asset_version (asset_id,version,content_hash,size,media_type,created_at)
      VALUES (?,?,NULL,NULL,NULL,?)
    `).run(existing.id, version, now);
    db.prepare(`
      UPDATE asset SET version=?, content_hash=NULL, size=NULL, media_type=NULL, updated_at=?, deleted_at=? WHERE id=?
    `).run(version, now, now, existing.id);
    db.prepare("DELETE FROM asset_version WHERE asset_id=? AND content_hash IS NOT NULL").run(existing.id);
    const seq = nextAssetSeq(db, input.workspaceId);
    insertChange(db, { workspaceId: input.workspaceId, seq, path: input.path, op: "delete", version, hash: null, size: null, mediaType: null, originClientId: origin, now });
    return { path: input.path, version, hash: null, size: null, mediaType: null, seq };
  });
}

export function restoreAsset(value: DbLike, input: RestoreAssetInput): AssetWriteResult {
  assertAssetPath(input.path);
  assertExpectedVersion(input.expectedVersion);
  assertVersion(input.version);
  const now = input.now ?? new Date().toISOString();
  const origin = input.originClientId ?? null;

  return transact(value, (db) => {
    const existing = readAssetRow(db, input.workspaceId, input.path);
    if (!existing) throw new AssetNotFoundError();
    if (existing.deleted_at !== null) throw new AssetVersionDeletedError();
    if (existing.version !== input.expectedVersion) throw new AssetConflictError(existing);
    const source = readVersion(db, existing.id, input.version);
    if (!source) throw new AssetVersionNotFoundError();
    if (source.content_hash === null || source.size === null || source.media_type === null) throw new AssetVersionDeletedError();
    const version = existing.version + 1;
    assertQuota(db, input.workspaceId, existing.id, version, source.content_hash, source.size);
    ensureBlobRow(db, source.content_hash, source.size, now);
    db.prepare(`
      INSERT INTO asset_version (asset_id,version,content_hash,size,media_type,created_at)
      VALUES (?,?,?,?,?,?)
    `).run(existing.id, version, source.content_hash, source.size, source.media_type, now);
    db.prepare(`
      UPDATE asset SET version=?, content_hash=?, size=?, media_type=?, updated_at=?, deleted_at=NULL WHERE id=?
    `).run(version, source.content_hash, source.size, source.media_type, now, existing.id);
    pruneContentVersions(db, existing.id);
    const seq = nextAssetSeq(db, input.workspaceId);
    insertChange(db, { workspaceId: input.workspaceId, seq, path: input.path, op: "upsert", version, hash: source.content_hash, size: source.size, mediaType: source.media_type, originClientId: origin, now });
    return { path: input.path, version, hash: source.content_hash, size: source.size, mediaType: source.media_type, seq };
  });
}

export interface AssetGcResult { tempsDeleted: number; blobsDeleted: number; }

export async function gcAssets(store: TeamDatabase, blobRoot: string, options: { now?: number; graceMs?: number } = {}): Promise<AssetGcResult> {
  const now = options.now ?? Date.now();
  const cutoff = now - (options.graceMs ?? DEFAULT_GC_GRACE_MS);
  const tempsDeleted = await removeStaleTemps(blobRoot, cutoff);
  const referenced = new Set((store.db.prepare("SELECT DISTINCT content_hash AS hash FROM asset_version WHERE content_hash IS NOT NULL").all() as Array<{ hash: string }>).map((row) => row.hash));
  const rows = store.db.prepare("SELECT hash, created_at FROM asset_blob").all() as Array<{ hash: string; created_at: string }>;
  const known = new Set(rows.map((row) => row.hash));
  let blobsDeleted = 0;
  for (const row of rows) {
    if (referenced.has(row.hash)) continue;
    const createdAt = Date.parse(row.created_at);
    if (Number.isFinite(createdAt) && createdAt >= cutoff) continue;
    await removeBlob(blobRoot, row.hash);
    store.db.prepare("DELETE FROM asset_blob WHERE hash=?").run(row.hash);
    blobsDeleted += 1;
  }
  for (const file of await listBlobFiles(blobRoot)) {
    if (referenced.has(file.hash) || known.has(file.hash)) continue;
    if (file.mtimeMs >= cutoff) continue;
    await rm(file.path, { force: true });
    blobsDeleted += 1;
  }
  return { tempsDeleted, blobsDeleted };
}
