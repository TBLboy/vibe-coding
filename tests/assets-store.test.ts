import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AssetConflictError,
  AssetInvalidCursorError,
  AssetNotFoundError,
  AssetQuotaError,
  AssetVersionDeletedError,
  AssetVersionNotFoundError,
  PathKindConflictError,
  assetHeadSeq,
  assetUsedBytes,
  deleteAsset,
  getAsset,
  getAssetVersion,
  listAssetChanges,
  listAssetVersions,
  restoreAsset,
  writeAsset,
  type AssetWriteResult,
} from "../server/domain/assets.ts";
import { getChanges } from "../server/domain/changes.ts";
import { writeDocument } from "../server/domain/documents.ts";
import { openTeamDatabase, type TeamDatabase } from "../server/store/sqlite.ts";
import {
  BlobCorruptError,
  BlobMissingError,
  BlobTooLargeError,
  blobSize,
  commitStagedBlob,
  openBlob,
  stageBlob,
} from "../server/store/blob.ts";
import { MAX_ASSET_BYTES } from "../shared/team-contracts/limits.ts";

const T = "2026-12-12T00:00:00.000Z";
const T2 = "2026-12-12T01:00:00.000Z";
const P = ".vibe/docs/a.bin";

function seed(db: { exec(sql: string): void }, id = "ws1", quota = 10_000_000_000): void {
  db.exec(`INSERT OR IGNORE INTO org (id, name, created_at) VALUES ('single', 'single', '${T}');
    INSERT INTO workspace (id, org_id, name, slug, created_by, created_at, type)
    VALUES ('${id}', 'single', 'W', '${id}', 'admin', '${T}', 'engineering-dev')`);
  db.prepare("UPDATE workspace SET asset_quota_bytes=? WHERE id=?").run(quota, id);
}

function open(quota?: number): TeamDatabase {
  const store = openTeamDatabase(":memory:");
  seed(store.db, "ws1", quota);
  return store;
}

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "vibe-assets-"));
}

async function put(
  store: TeamDatabase,
  root: string,
  path: string,
  content: Buffer,
  expectedVersion: number,
  mediaType = "application/octet-stream",
  now = T,
): Promise<AssetWriteResult> {
  const staged = await stageBlob(root, [content], MAX_ASSET_BYTES);
  await commitStagedBlob(root, staged);
  return writeAsset(store, { workspaceId: "ws1", path, expectedVersion, hash: staged.hash, size: staged.size, mediaType, now });
}

async function readAll(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

test("blob staging enforces the size limit, deduplicates content and reads it back", async () => {
  const root = tempRoot();
  try {
    const staged = await stageBlob(root, [Buffer.from("hello"), Buffer.from(" world")], 100);
    assert.equal(staged.size, 11);
    await commitStagedBlob(root, staged);
    assert.equal(await blobSize(root, staged.hash), 11);
    const opened = await openBlob(root, staged.hash);
    assert.equal(opened.size, 11);
    assert.equal((await readAll(opened.stream)).toString(), "hello world");

    const duplicate = await stageBlob(root, [Buffer.from("hello world")], 100);
    await commitStagedBlob(root, duplicate);
    assert.deepEqual(readdirSync(join(root, ".tmp")), []);
    assert.equal(readdirSync(join(root, staged.hash.slice(0, 2))).filter((name) => name === staged.hash).length, 1);

    await assert.rejects(() => stageBlob(root, [Buffer.alloc(6)], 5), BlobTooLargeError);
    assert.deepEqual(readdirSync(join(root, ".tmp")), []);
    const boundary = await stageBlob(root, [Buffer.alloc(5)], 5);
    assert.equal(boundary.size, 5);
    await commitStagedBlob(root, boundary);
    await assert.rejects(() => blobSize(root, "0".repeat(64)), BlobMissingError);

    const mismatchTemp = join(root, ".tmp", "mismatch");
    writeFileSync(mismatchTemp, Buffer.alloc(2));
    await assert.rejects(
      () => commitStagedBlob(root, { hash: staged.hash, size: 2, tempPath: mismatchTemp }),
      BlobCorruptError,
    );
    assert.equal(readdirSync(join(root, ".tmp")).includes("mismatch"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("asset writes deduplicate blobs and return idempotent metadata for the same hash", async () => {
  const store = open();
  const root = tempRoot();
  try {
    const first = await put(store, root, P, Buffer.from("first"), 0);
    assert.deepEqual(first, { path: P, version: 1, hash: first.hash, size: 5, mediaType: "application/octet-stream", seq: 1 });
    assert.equal((store.db.prepare("SELECT count(*) AS n FROM asset_blob").get() as { n: number }).n, 1);
    const again = await put(store, root, P, Buffer.from("first"), 1);
    assert.equal(again.version, 1);
    assert.equal(again.seq, 1);
    assert.equal((store.db.prepare("SELECT count(*) AS n FROM asset_change").get() as { n: number }).n, 1);

    const second = await put(store, root, P, Buffer.from("second"), 1);
    assert.equal(second.version, 2);
    assert.equal(second.seq, 2);
    assert.equal(assetHeadSeq(store, "ws1"), 2);
    assert.deepEqual(listAssetVersions(store, "ws1", P)?.map((version) => [version.version, version.seq, version.op]), [
      [1, 1, "upsert"],
      [2, 2, "upsert"],
    ]);
    assert.equal(getAssetVersion(store, "ws1", P, 1)?.hash, first.hash);
    assert.equal(getAssetVersion(store, "ws1", P, 2)?.hash, second.hash);
    assert.equal(getAssetVersion(store, "ws1", P, 99), null);
    assert.equal((store.db.prepare("SELECT count(*) AS n FROM asset_blob").get() as { n: number }).n, 2);
    assert.equal(assetUsedBytes(store, "ws1"), 11);

    const other = await put(store, root, ".vibe/docs/other.bin", Buffer.from("first"), 0);
    assert.equal(other.version, 1);
    assert.equal((store.db.prepare("SELECT count(*) AS n FROM asset_blob").get() as { n: number }).n, 2);
    assert.equal(assetUsedBytes(store, "ws1"), 11);
    assert.equal(readdirSync(join(root, first.hash!.slice(0, 2))).filter((name) => name === first.hash).length, 1);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("retention keeps four content versions and drops the oldest", async () => {
  const store = open();
  const root = tempRoot();
  try {
    for (let index = 1; index <= 5; index += 1) {
      await put(store, root, P, Buffer.alloc(10 + index, index), index - 1);
    }
    assert.deepEqual(listAssetVersions(store, "ws1", P)?.map((version) => version.version), [2, 3, 4, 5]);
    assert.equal((store.db.prepare("SELECT count(*) AS n FROM asset_version WHERE content_hash IS NOT NULL").get() as { n: number }).n, 4);
    assert.equal((store.db.prepare("SELECT count(*) AS n FROM asset_blob").get() as { n: number }).n, 5);
    assert.equal(assetUsedBytes(store, "ws1"), 12 + 13 + 14 + 15);

    await put(store, root, P, Buffer.alloc(16, 6), 5);
    assert.deepEqual(listAssetVersions(store, "ws1", P)?.map((version) => version.version), [3, 4, 5, 6]);
    assert.equal(assetUsedBytes(store, "ws1"), 13 + 14 + 15 + 16);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("delete writes a tombstone, prunes content and revives above the tombstone version", async () => {
  const store = open();
  const root = tempRoot();
  try {
    await put(store, root, P, Buffer.from("one"), 0);
    await put(store, root, P, Buffer.from("two"), 1);
    const deleted = deleteAsset(store, { workspaceId: "ws1", path: P, expectedVersion: 2, now: T2 });
    assert.deepEqual(deleted, { path: P, version: 3, hash: null, size: null, mediaType: null, seq: 3 });
    const current = getAsset(store, "ws1", P);
    assert.equal(current?.version, 3);
    assert.equal(current?.hash, null);
    assert.equal(current?.deletedAt, T2);
    assert.deepEqual(listAssetVersions(store, "ws1", P)?.map((version) => [version.version, version.op]), [[3, "delete"]]);
    assert.equal(getAssetVersion(store, "ws1", P, 2), null);
    assert.equal(getAssetVersion(store, "ws1", P, 3)?.deletedAt, T2);
    assert.equal(assetUsedBytes(store, "ws1"), 0);
    assert.throws(() => deleteAsset(store, { workspaceId: "ws1", path: P, expectedVersion: 3 }), AssetNotFoundError);
    assert.throws(() => restoreAsset(store, { workspaceId: "ws1", path: P, expectedVersion: 3, version: 3 }), AssetVersionDeletedError);
    assert.throws(
      () => writeAsset(store, { workspaceId: "ws1", path: P, expectedVersion: 2, hash: "a".repeat(64), size: 1, mediaType: "x/y" }),
      (error: unknown) => error instanceof AssetConflictError && error.currentVersion === 3,
    );

    const revived = await put(store, root, P, Buffer.from("three"), 0);
    assert.equal(revived.version, 4);
    assert.equal(revived.seq, 4);
    assert.equal(getAsset(store, "ws1", P)?.deletedAt, null);
    assert.deepEqual(listAssetVersions(store, "ws1", P)?.map((version) => [version.version, version.op]), [
      [3, "delete"],
      [4, "upsert"],
    ]);

    const restorePath = ".vibe/docs/restore.bin";
    await put(store, root, restorePath, Buffer.from("old"), 0);
    await put(store, root, restorePath, Buffer.from("new"), 1);
    const restored = restoreAsset(store, { workspaceId: "ws1", path: restorePath, expectedVersion: 2, version: 1, now: T2 });
    assert.equal(restored.version, 3);
    assert.equal(restored.hash, getAssetVersion(store, "ws1", restorePath, 1)?.hash);
    assert.equal(getAsset(store, "ws1", restorePath)?.version, 3);
    assert.throws(
      () => restoreAsset(store, { workspaceId: "ws1", path: restorePath, expectedVersion: 3, version: 99 }),
      AssetVersionNotFoundError,
    );
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("quota projection accepts retention rotation and rejects only the over-quota upload", async () => {
  const store = open(40);
  const root = tempRoot();
  try {
    for (let index = 1; index <= 5; index += 1) {
      await put(store, root, P, Buffer.alloc(10, index), index - 1);
    }
    assert.equal(assetUsedBytes(store, "ws1"), 40);
    const headBefore = assetHeadSeq(store, "ws1");
    await assert.rejects(
      () => put(store, root, ".vibe/docs/b.bin", Buffer.alloc(1, 7), 0),
      (error: unknown) => error instanceof AssetQuotaError
        && error.quotaBytes === 40 && error.usedBytes === 41 && error.assetBytes === 1,
    );
    assert.equal(getAsset(store, "ws1", ".vibe/docs/b.bin"), null);
    assert.equal(assetHeadSeq(store, "ws1"), headBefore);

    deleteAsset(store, { workspaceId: "ws1", path: P, expectedVersion: 5, now: T2 });
    assert.equal(assetUsedBytes(store, "ws1"), 0);
    const smaller = await put(store, root, ".vibe/docs/b.bin", Buffer.alloc(1, 7), 0);
    assert.equal(smaller.version, 1);
    assert.equal(assetUsedBytes(store, "ws1"), 1);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("quota counts identical content once across assets", async () => {
  const store = open(10);
  const root = tempRoot();
  try {
    const content = Buffer.alloc(10, 3);
    await put(store, root, P, content, 0);
    await put(store, root, ".vibe/docs/duplicate.bin", content, 0);
    assert.equal(assetUsedBytes(store, "ws1"), 10);
    assert.equal((store.db.prepare("SELECT count(*) AS n FROM asset_blob").get() as { n: number }).n, 1);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("asset writes reject live document paths and case-folded asset collisions", async () => {
  const store = open();
  const root = tempRoot();
  try {
    writeDocument(store, { workspaceId: "ws1", path: ".vibe/docs/shared.txt", content: "document", expectedVersion: 0 });
    await assert.rejects(() => put(store, root, ".vibe/docs/shared.txt", Buffer.from("asset"), 0), PathKindConflictError);
    assert.equal(getAsset(store, "ws1", ".vibe/docs/shared.txt"), null);

    await put(store, root, ".vibe/docs/Notes.bin", Buffer.from("asset"), 0);
    await assert.rejects(() => put(store, root, ".vibe/docs/notes.bin", Buffer.from("asset"), 0), PathKindConflictError);
    await put(store, root, ".vibe/docs/Dir", Buffer.from("asset"), 0);
    await assert.rejects(() => put(store, root, ".vibe/docs/dir/file.bin", Buffer.from("asset"), 0), PathKindConflictError);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("asset feed keeps sequences contiguous and coalesces pruned versions to current state", async () => {
  const store = open();
  const root = tempRoot();
  try {
    writeDocument(store, { workspaceId: "ws1", path: ".vibe/docs/a.md", content: "doc", expectedVersion: 0 });
    assert.equal(assetHeadSeq(store, "ws1"), 0);
    const currentHashes: string[] = [];
    for (let index = 1; index <= 5; index += 1) {
      const result = await put(store, root, P, Buffer.alloc(index + 1, index), index - 1);
      currentHashes.push(result.hash!);
    }
    const feed = listAssetChanges(store, { workspaceId: "ws1", since: 0 });
    assert.equal(feed.headSeq, 5);
    assert.equal(feed.changes.length, 5);
    for (const change of feed.changes) {
      assert.equal(change.op, "upsert");
      assert.equal(change.version, 5);
      assert.equal(change.hash, currentHashes[4]);
    }

    await put(store, root, ".vibe/docs/b.bin", Buffer.from("b"), 0);
    deleteAsset(store, { workspaceId: "ws1", path: ".vibe/docs/b.bin", expectedVersion: 1, now: T2 });
    const withDelete = listAssetChanges(store, { workspaceId: "ws1", since: 0 });
    assert.equal(withDelete.headSeq, 7);
    assert.deepEqual(withDelete.changes.filter((change) => change.path === ".vibe/docs/b.bin").map((change) => [change.seq, change.op, change.version]), [
      [6, "delete", 2],
      [7, "delete", 2],
    ]);

    store.db.exec("DELETE FROM asset_change WHERE workspace_id='ws1' AND seq=2");
    assert.throws(() => listAssetChanges(store, { workspaceId: "ws1", since: 1 }), AssetInvalidCursorError);
    assert.throws(() => listAssetChanges(store, { workspaceId: "ws1", since: 0 }), AssetInvalidCursorError);
    assert.throws(() => listAssetChanges(store, { workspaceId: "ws1", since: 8 }), AssetInvalidCursorError);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("asset feed limit does not skip a sequence", async () => {
  const store = open();
  const root = tempRoot();
  try {
    for (let index = 0; index < 3; index += 1) await put(store, root, `.vibe/docs/${index}.bin`, Buffer.from(`v${index}`), 0);
    const first = listAssetChanges(store, { workspaceId: "ws1", since: 0, limit: 2 });
    assert.deepEqual(first.changes.map((change) => change.seq), [1, 2]);
    assert.equal(first.headSeq, 3);
    const second = listAssetChanges(store, { workspaceId: "ws1", since: 2 });
    assert.deepEqual(second.changes.map((change) => change.seq), [3]);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a late asset_change failure rolls back asset, version, blob row and sequence", async () => {
  const store = open();
  const root = tempRoot();
  try {
    const first = await put(store, root, P, Buffer.from("one"), 0);
    store.db.exec("CREATE TRIGGER reject_asset_change BEFORE INSERT ON asset_change BEGIN SELECT RAISE(ABORT, 'injected asset failure'); END;");
    await assert.rejects(() => put(store, root, P, Buffer.from("two"), 1), /injected asset failure/);
    assert.equal(getAsset(store, "ws1", P)?.hash, first.hash);
    assert.equal((store.db.prepare("SELECT count(*) AS n FROM asset_version").get() as { n: number }).n, 1);
    assert.equal((store.db.prepare("SELECT count(*) AS n FROM asset_blob").get() as { n: number }).n, 1);
    assert.equal(assetHeadSeq(store, "ws1"), 1);
    store.db.exec("DROP TRIGGER reject_asset_change");
    assert.equal((await put(store, root, P, Buffer.from("two"), 1)).seq, 2);
    assert.equal(assetHeadSeq(store, "ws1"), 2);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("document and asset sequences stay independent", async () => {
  const store = open();
  const root = tempRoot();
  try {
    writeDocument(store, { workspaceId: "ws1", path: ".vibe/docs/a.md", content: "one", expectedVersion: 0 });
    assert.equal(assetHeadSeq(store, "ws1"), 0);
    await put(store, root, P, Buffer.from("asset"), 0);
    assert.equal(getChanges(store, { workspaceId: "ws1", since: 0 }).changes.length, 1);
    assert.equal(assetHeadSeq(store, "ws1"), 1);
    writeDocument(store, { workspaceId: "ws1", path: ".vibe/docs/a.md", content: "two", expectedVersion: 1 });
    assert.equal(assetHeadSeq(store, "ws1"), 1);
    assert.equal(getChanges(store, { workspaceId: "ws1", since: 0 }).changes.length, 2);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
