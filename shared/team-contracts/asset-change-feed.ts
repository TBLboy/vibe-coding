import { validateServerPath } from "./layout.ts";

export interface AssetChange {
  seq: number;
  path: string;
  op: "upsert" | "delete";
  version: number;
  hash?: string;
  size?: number;
  mediaType?: string;
}

const HASH_PATTERN = /^[0-9a-f]{64}$/u;
const MEDIA_TYPE_PATTERN = /^[\x20-\x7E]{1,255}$/u;
const ASSET_ROOT = ".vibe/docs/";

function assertNonNegativeInteger(value: unknown, field: string): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`asset-change-feed: invalid ${field}`);
  }
}

function assertPositiveInteger(value: unknown, field: string): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`asset-change-feed: invalid ${field}`);
  }
}

function assertHash(value: unknown): asserts value is string {
  if (typeof value !== "string" || !HASH_PATTERN.test(value)) {
    throw new Error("asset-change-feed: invalid hash");
  }
}

function assertMediaType(value: unknown): asserts value is string {
  if (typeof value !== "string" || !MEDIA_TYPE_PATTERN.test(value)) {
    throw new Error("asset-change-feed: invalid mediaType");
  }
}

function validAssetPath(path: string): boolean {
  return path.length > ASSET_ROOT.length && path.startsWith(ASSET_ROOT) && validateServerPath(path).ok;
}

export function validateAssetChanges(since: number, changes: AssetChange[]): void {
  assertNonNegativeInteger(since, "since");
  if (!Array.isArray(changes)) throw new Error("asset-change-feed: invalid changes");

  let expected = since + 1;
  for (const change of changes) {
    if (typeof change !== "object" || change === null) throw new Error("asset-change-feed: invalid change");
    assertPositiveInteger(change.seq, "seq");
    if (change.seq !== expected) throw new Error("asset-change-feed: sequence is not contiguous");
    expected += 1;

    if (typeof change.path !== "string" || !validAssetPath(change.path)) {
      throw new Error("asset-change-feed: invalid path");
    }
    if (change.op !== "upsert" && change.op !== "delete") {
      throw new Error("asset-change-feed: invalid op");
    }
    assertPositiveInteger(change.version, "version");

    if (change.op === "upsert") {
      assertHash(change.hash);
      assertNonNegativeInteger(change.size, "size");
      assertMediaType(change.mediaType);
    } else if (change.hash !== undefined || change.size !== undefined || change.mediaType !== undefined) {
      throw new Error("asset-change-feed: delete change must not carry metadata");
    }
  }
}
