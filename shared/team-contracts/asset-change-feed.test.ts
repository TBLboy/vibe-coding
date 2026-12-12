import assert from "node:assert/strict";
import test from "node:test";
import { validateAssetChanges, type AssetChange } from "./asset-change-feed.ts";
import { DEFAULT_ASSET_QUOTA_BYTES, MAX_ASSET_BYTES, MAX_ASSET_VERSIONS } from "./limits.ts";

const HASH = "a".repeat(64);
const PATH = ".vibe/docs/report.pdf";

function upsert(seq: number): AssetChange {
  return { seq, path: PATH, op: "upsert", version: seq, hash: HASH, size: 5_000_000, mediaType: "application/pdf" };
}

function remove(seq: number): AssetChange {
  return { seq, path: PATH, op: "delete", version: seq };
}

test("asset limits stay decimal and stable", () => {
  assert.equal(MAX_ASSET_BYTES, 50_000_000);
  assert.equal(MAX_ASSET_VERSIONS, 3);
  assert.equal(DEFAULT_ASSET_QUOTA_BYTES, 10_000_000_000);
});

test("asset change feed accepts a contiguous upsert/delete batch", () => {
  validateAssetChanges(3, [upsert(4), remove(5)]);
  validateAssetChanges(5, []);
});

test("asset change feed accepts a zero-byte asset and a 255-character media type", () => {
  validateAssetChanges(0, [{ ...upsert(1), size: 0, mediaType: "x".repeat(255) }]);
});

test("asset change feed rejects sequence gaps and unsafe counters", () => {
  assert.throws(() => validateAssetChanges(3, [upsert(5)]), /contiguous/);
  assert.throws(() => validateAssetChanges(3, [upsert(4), upsert(6)]), /contiguous/);
  assert.throws(() => validateAssetChanges(3, [{ ...upsert(4), seq: 0 }]), /seq/);
});

test("asset change feed validates paths, versions, operations, hashes, sizes and media types", () => {
  assert.throws(() => validateAssetChanges(0, [{ ...upsert(1), path: "AGENTS.md" }]), /path/);
  assert.throws(() => validateAssetChanges(0, [{ ...upsert(1), path: ".vibe/docs/" }]), /path/);
  assert.throws(() => validateAssetChanges(0, [{ ...upsert(1), path: "../escape" }]), /path/);
  assert.throws(() => validateAssetChanges(0, [{ ...upsert(1), version: 0 }]), /version/);
  assert.throws(() => validateAssetChanges(0, [{ ...upsert(1), op: "other" as "upsert" }]), /op/);
  assert.throws(() => validateAssetChanges(0, [{ ...upsert(1), hash: "bad" }]), /hash/);
  assert.throws(() => validateAssetChanges(0, [{ ...upsert(1), hash: HASH.toUpperCase() }]), /hash/);
  assert.throws(() => validateAssetChanges(0, [{ ...upsert(1), size: -1 }]), /size/);
  assert.throws(() => validateAssetChanges(0, [{ ...upsert(1), size: 0.5 }]), /size/);
  assert.throws(() => validateAssetChanges(0, [{ ...upsert(1), mediaType: "" }]), /mediaType/);
  assert.throws(() => validateAssetChanges(0, [{ ...upsert(1), mediaType: "x".repeat(256) }]), /mediaType/);
  assert.throws(() => validateAssetChanges(0, [{ ...upsert(1), mediaType: "application/pdf\r\n" }]), /mediaType/);
});

test("asset change feed requires upsert metadata and forbids it on delete", () => {
  const { size: _size, ...withoutSize } = upsert(1);
  const { mediaType: _mediaType, ...withoutMediaType } = upsert(1);
  assert.throws(() => validateAssetChanges(0, [withoutSize as AssetChange]), /size/);
  assert.throws(() => validateAssetChanges(0, [withoutMediaType as AssetChange]), /mediaType/);
  assert.throws(() => validateAssetChanges(0, [{ ...remove(1), hash: HASH }]), /delete/);
  assert.throws(() => validateAssetChanges(0, [{ ...remove(1), size: 0 }]), /delete/);
  assert.throws(() => validateAssetChanges(0, [{ ...remove(1), mediaType: "application/pdf" }]), /delete/);
});

test("asset change feed rejects invalid cursors and unsafe integers", () => {
  for (const since of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => validateAssetChanges(since, []), /since/);
  }
  for (const size of [0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => validateAssetChanges(0, [{ ...upsert(1), size }]), /size/);
  }
  for (const seq of [0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => validateAssetChanges(0, [{ ...upsert(1), seq }]), /seq/);
  }
});
