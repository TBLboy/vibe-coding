import { createHash, randomUUID } from "node:crypto";
import { createReadStream, type ReadStream } from "node:fs";
import { chmod, link, mkdir, open, readdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

const HASH_PATTERN = /^[0-9a-f]{64}$/u;

export class BlobTooLargeError extends Error {
  readonly code = "asset_too_large";
  constructor() { super("asset is too large"); this.name = "BlobTooLargeError"; }
}

export class BlobMissingError extends Error {
  readonly code = "asset_blob_missing";
  constructor() { super("asset blob is missing"); this.name = "BlobMissingError"; }
}

export class BlobCorruptError extends Error {
  readonly code = "asset_blob_corrupt";
  constructor() { super("asset blob size does not match its metadata"); this.name = "BlobCorruptError"; }
}

export interface StagedBlob {
  hash: string;
  size: number;
  tempPath: string;
}

export interface BlobFileInfo {
  hash: string;
  path: string;
  size: number;
  mtimeMs: number;
}

function assertHash(hash: string): void {
  if (!HASH_PATTERN.test(hash)) throw new Error("invalid asset hash");
}

export function blobPath(root: string, hash: string): string {
  assertHash(hash);
  return join(root, hash.slice(0, 2), hash);
}

export function tempDirectory(root: string): string {
  return join(root, ".tmp");
}

export async function ensureBlobRoot(root: string): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  await mkdir(tempDirectory(root), { recursive: true, mode: 0o700 });
}

async function writeAll(handle: Awaited<ReturnType<typeof open>>, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.length) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset);
    if (bytesWritten === 0) throw new Error("asset write made no progress");
    offset += bytesWritten;
  }
}

/** Streams one upload into a private temp file while hashing; the caller commits it after validation. */
export async function stageBlob(root: string, source: AsyncIterable<Uint8Array>, maxBytes: number): Promise<StagedBlob> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error("invalid asset size limit");
  await ensureBlobRoot(root);
  const tempPath = join(tempDirectory(root), randomUUID());
  const hash = createHash("sha256");
  let size = 0;
  const handle = await open(tempPath, "wx", 0o600);
  try {
    for await (const value of source) {
      const chunk = Buffer.from(value);
      size += chunk.length;
      if (size > maxBytes) throw new BlobTooLargeError();
      hash.update(chunk);
      await writeAll(handle, chunk);
    }
    await handle.sync();
    await handle.close();
    return { hash: hash.digest("hex"), size, tempPath };
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(tempPath, { force: true });
    throw error;
  }
}

/** Publishes a staged blob without overwriting an existing shard; identical content is deduplicated. */
export async function commitStagedBlob(root: string, staged: StagedBlob): Promise<string> {
  assertHash(staged.hash);
  const target = blobPath(root, staged.hash);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  try {
    await link(staged.tempPath, target);
    await chmod(target, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      await rm(staged.tempPath, { force: true });
      throw error;
    }
    const existing = await stat(target);
    if (!existing.isFile() || existing.size !== staged.size) {
      await rm(staged.tempPath, { force: true });
      throw new BlobCorruptError();
    }
  }
  await rm(staged.tempPath, { force: true });
  return target;
}

export async function blobSize(root: string, hash: string): Promise<number> {
  try {
    const info = await stat(blobPath(root, hash));
    if (!info.isFile()) throw new BlobCorruptError();
    return info.size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new BlobMissingError();
    throw error;
  }
}

export async function openBlob(root: string, hash: string): Promise<{ stream: ReadStream; size: number }> {
  const size = await blobSize(root, hash);
  return { stream: createReadStream(blobPath(root, hash)), size };
}

export async function removeBlob(root: string, hash: string): Promise<void> {
  await rm(blobPath(root, hash), { force: true });
}

export async function removeStaleTemps(root: string, olderThanMs: number): Promise<number> {
  const dir = tempDirectory(root);
  let names: string[];
  try { names = await readdir(dir); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  let removed = 0;
  for (const name of names) {
    const path = join(dir, name);
    try {
      const info = await stat(path);
      if (info.isFile() && info.mtimeMs < olderThanMs) { await rm(path, { force: true }); removed += 1; }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return removed;
}

export async function listBlobFiles(root: string): Promise<BlobFileInfo[]> {
  let shards: string[];
  try { shards = await readdir(root); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const out: BlobFileInfo[] = [];
  for (const shard of shards) {
    if (!/^[0-9a-f]{2}$/u.test(shard)) continue;
    const directory = join(root, shard);
    let names: string[];
    try { names = await readdir(directory); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (const name of names) {
      if (!HASH_PATTERN.test(name)) continue;
      const path = join(directory, name);
      try {
        const info = await stat(path);
        if (info.isFile()) out.push({ hash: name, path, size: info.size, mtimeMs: info.mtimeMs });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }
  return out;
}
