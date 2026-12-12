import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteAsset, gcAssets, writeAsset, type AssetWriteResult } from "../server/domain/assets.ts";
import { openTeamDatabase, type TeamDatabase } from "../server/store/sqlite.ts";
import { blobPath, commitStagedBlob, ensureBlobRoot, stageBlob } from "../server/store/blob.ts";
import { MAX_ASSET_BYTES } from "../shared/team-contracts/limits.ts";

const NOW = Date.parse("2026-12-12T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const OLD = new Date(NOW - 2 * DAY);
const OLD_LABEL = OLD.toISOString();
const RECENT_LABEL = new Date(NOW - 60 * 60 * 1000).toISOString();
const P = ".vibe/docs/a.bin";

function seed(db: { exec(sql: string): void }, id: string): void {
  db.exec(`INSERT OR IGNORE INTO org (id, name, created_at) VALUES ('single', 'single', '${OLD_LABEL}');
    INSERT INTO workspace (id, org_id, name, slug, created_by, created_at, type)
    VALUES ('${id}', 'single', 'W', '${id}', 'admin', '${OLD_LABEL}', 'engineering-dev')`);
}

function open(): TeamDatabase {
  const store = openTeamDatabase(":memory:");
  seed(store.db, "ws1");
  seed(store.db, "ws2");
  return store;
}

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "vibe-assets-gc-"));
}

async function put(
  store: TeamDatabase,
  root: string,
  workspaceId: string,
  path: string,
  content: Buffer,
  expectedVersion: number,
  now = RECENT_LABEL,
): Promise<AssetWriteResult> {
  const staged = await stageBlob(root, [content], MAX_ASSET_BYTES);
  await commitStagedBlob(root, staged);
  return writeAsset(store, { workspaceId, path, expectedVersion, hash: staged.hash, size: staged.size, mediaType: "application/octet-stream", now });
}

test("startup GC removes stale temp files and keeps recent ones", async () => {
  const store = open();
  const root = tempRoot();
  try {
    await ensureBlobRoot(root);
    const stale = join(root, ".tmp", "stale");
    const fresh = join(root, ".tmp", "fresh");
    writeFileSync(stale, "stale");
    writeFileSync(fresh, "fresh");
    utimesSync(stale, OLD, OLD);
    const result = await gcAssets(store, root, { now: NOW, graceMs: DAY });
    assert.equal(result.tempsDeleted, 1);
    assert.equal(existsSync(stale), false);
    assert.equal(existsSync(fresh), true);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("startup GC removes only old unreferenced blobs and asset_blob rows", async () => {
  const store = open();
  const root = tempRoot();
  try {
    const oldOrphan = await stageBlob(root, [Buffer.from("old-orphan")], MAX_ASSET_BYTES);
    await commitStagedBlob(root, oldOrphan);
    utimesSync(blobPath(root, oldOrphan.hash), OLD, OLD);

    const recentOrphan = await stageBlob(root, [Buffer.from("recent-orphan")], MAX_ASSET_BYTES);
    await commitStagedBlob(root, recentOrphan);

    const missingHash = "f".repeat(64);
    store.db.prepare("INSERT INTO asset_blob (hash,size,created_at) VALUES (?,?,?)").run(missingHash, 3, OLD_LABEL);

    const oldReferenced = await put(store, root, "ws1", P, Buffer.from("shared-old"), 0, OLD_LABEL);
    deleteAsset(store, { workspaceId: "ws1", path: P, expectedVersion: 1, now: OLD_LABEL });
    await put(store, root, "ws2", P, Buffer.from("shared-old"), 0, OLD_LABEL);

    const recentRow = await put(store, root, "ws1", ".vibe/docs/recent-row.bin", Buffer.from("recent-row"), 0);
    deleteAsset(store, { workspaceId: "ws1", path: ".vibe/docs/recent-row.bin", expectedVersion: 1, now: RECENT_LABEL });

    const result = await gcAssets(store, root, { now: NOW, graceMs: DAY });
    assert.equal(result.blobsDeleted, 2);
    assert.equal(existsSync(blobPath(root, oldOrphan.hash)), false);
    assert.equal(existsSync(blobPath(root, recentOrphan.hash)), true);
    assert.equal(existsSync(blobPath(root, oldReferenced.hash!)), true);
    assert.equal(existsSync(blobPath(root, recentRow.hash!)), true);
    const rows = (store.db.prepare("SELECT hash FROM asset_blob ORDER BY hash").all() as Array<{ hash: string }>).map((row) => row.hash);
    assert.equal(rows.includes(missingHash), false);
    assert.equal(rows.includes(oldOrphan.hash), false);
    assert.equal(rows.includes(recentOrphan.hash), false);
    assert.equal(rows.includes(oldReferenced.hash!), true);
    assert.equal(rows.includes(recentRow.hash!), true);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("startup GC removes an old unreferenced row even when its blob file is present", async () => {
  const store = open();
  const root = tempRoot();
  try {
    const oldRow = await put(store, root, "ws1", P, Buffer.from("old-row"), 0, OLD_LABEL);
    deleteAsset(store, { workspaceId: "ws1", path: P, expectedVersion: 1, now: OLD_LABEL });
    assert.equal(existsSync(blobPath(root, oldRow.hash!)), true);
    const result = await gcAssets(store, root, { now: NOW, graceMs: DAY });
    assert.equal(result.blobsDeleted, 1);
    assert.equal(existsSync(blobPath(root, oldRow.hash!)), false);
    assert.equal((store.db.prepare("SELECT count(*) AS n FROM asset_blob WHERE hash=?").get(oldRow.hash!) as { n: number }).n, 0);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
