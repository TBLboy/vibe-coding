import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { once } from 'node:events';
import http, { type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import https from 'node:https';
import { assertId } from '../../shared/team-contracts/binding.ts';
import { validateServerPath } from '../../shared/team-contracts/layout.ts';
import { MAX_ASSET_BYTES } from '../../shared/team-contracts/limits.ts';
import { validateAssetChanges, type AssetChange } from '../../shared/team-contracts/asset-change-feed.ts';
import { TeamError, object } from './client.ts';

const ASSET_ROOT = '.vibe/docs/';
const HASH_PATTERN = /^[0-9a-f]{64}$/u;
const MEDIA_TYPE_PATTERN = /^[\x20-\x7E]{1,255}$/u;
const JSON_LIMIT = 1024 * 1024;

export interface AssetMetadata {
  path: string;
  version: number;
  hash: string | null;
  size: number | null;
  mediaType: string | null;
  seq: number;
}
export interface AssetHistoryEntry {
  version: number;
  op: 'upsert' | 'delete';
  hash: string | null;
  size: number | null;
  mediaType: string | null;
  at: string;
  seq: number;
}
export interface AssetDownload {
  body: IncomingMessage;
  version: number;
  size: number;
  mediaType: string;
  headers: IncomingHttpHeaders;
}
export interface AssetRequestOptions {
  deadline?: number;
  signal?: AbortSignal;
}
export interface PutAssetOptions extends AssetRequestOptions {
  hash: string;
  size: number;
  mediaType: string;
  expectedVersion: number;
  clientId?: string;
}
export interface WriteAssetOptions extends AssetRequestOptions {
  expectedVersion: number;
  clientId?: string;
}
export interface AssetFeed {
  changes: unknown[];
  headSeq: number;
}

interface Exchange {
  res: IncomingMessage;
  cleanup: () => void;
}
interface ExchangeOptions extends AssetRequestOptions {
  method: string;
  headers?: Record<string, string>;
  body?: AsyncIterable<Uint8Array>;
}

function positive(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new TeamError('invalid_response', 0, { field });
  return value;
}
function nonNegative(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new TeamError('invalid_response', 0, { field });
  return value;
}
function assetPath(path: unknown): string {
  if (typeof path !== 'string' || !path.startsWith(ASSET_ROOT) || !validateServerPath(path).ok) throw new TeamError('invalid_path');
  return path;
}
function metadata(value: unknown, expectedPath: string, allowDeleted = false): AssetMetadata {
  const record = object(value);
  if (record.path !== expectedPath) throw new TeamError('invalid_response');
  const version = positive(record.version, 'version'), seq = nonNegative(record.seq, 'seq');
  if (record.hash === null && record.size === null && record.mediaType === null && allowDeleted) {
    return { path: expectedPath, version, hash: null, size: null, mediaType: null, seq };
  }
  if (typeof record.hash !== 'string' || !HASH_PATTERN.test(record.hash)) throw new TeamError('invalid_response');
  const size = nonNegative(record.size, 'size');
  if (size > MAX_ASSET_BYTES) throw new TeamError('invalid_response');
  if (typeof record.mediaType !== 'string' || !MEDIA_TYPE_PATTERN.test(record.mediaType)) throw new TeamError('invalid_response');
  return { path: expectedPath, version, hash: record.hash, size, mediaType: record.mediaType, seq };
}
function historyEntry(value: unknown): AssetHistoryEntry {
  const record = object(value);
  const version = positive(record.version, 'version'), seq = nonNegative(record.seq, 'seq');
  if (record.op !== 'upsert' && record.op !== 'delete') throw new TeamError('invalid_response');
  if (typeof record.at !== 'string') throw new TeamError('invalid_response');
  if (record.op === 'delete') {
    if (record.hash !== null || record.size !== null || record.mediaType !== null) throw new TeamError('invalid_response');
    return { version, op: 'delete', hash: null, size: null, mediaType: null, at: record.at, seq };
  }
  if (typeof record.hash !== 'string' || !HASH_PATTERN.test(record.hash)) throw new TeamError('invalid_response');
  const size = nonNegative(record.size, 'size');
  if (size > MAX_ASSET_BYTES || typeof record.mediaType !== 'string' || !MEDIA_TYPE_PATTERN.test(record.mediaType)) throw new TeamError('invalid_response');
  return { version, op: 'upsert', hash: record.hash, size, mediaType: record.mediaType, at: record.at, seq };
}
function errorCode(status: number, value: unknown): TeamError {
  let code = '', details: unknown;
  try {
    const error = (object(value) as { error?: unknown }).error;
    if (error && typeof error === 'object' && !Array.isArray(error)) {
      const record = error as Record<string, unknown>;
      if (typeof record.code === 'string') code = record.code;
      details = record.details;
    }
  } catch {}
  if (status === 401 || status === 403) code = 'authentication_required';
  return new TeamError(code || `http_${status}`, status, details);
}

/** Raw asset transport, independent of the JSON document client and its response-size cap. */
export class AssetClient {
  readonly serverUrl: string;
  readonly token: string;
  readonly workspaceId: string;

  constructor(serverUrl: string, token: string, workspaceId: string) {
    assertId(workspaceId, 'workspaceId');
    this.serverUrl = serverUrl.replace(/\/+$/u, '');
    this.token = token;
    this.workspaceId = workspaceId;
  }

  private path(path: string): string {
    return `/workspaces/${encodeURIComponent(this.workspaceId)}/assets/${encodeURIComponent(assetPath(path))}`;
  }
  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { authorization: `Bearer ${this.token}`, accept: 'application/json', ...extra };
  }
  private deadline(options: AssetRequestOptions): number {
    return options.deadline ?? Date.now() + 300000;
  }

  private async exchange(path: string, options: ExchangeOptions): Promise<Exchange> {
    const remaining = this.deadline(options) - Date.now();
    if (remaining <= 0 || options.signal?.aborted) throw new TeamError('budget_exhausted');
    const url = new URL(`${this.serverUrl}/api${path}`);
    const controller = new AbortController();
    const sourceController = new AbortController();
    let timedOut = false, settled = false, cleaned = false;
    const abort = () => controller.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, remaining);
    timer.unref();
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      sourceController.abort();
    };
    const request = (url.protocol === 'https:' ? https : http).request(url, {
      method: options.method,
      headers: options.headers,
      signal: controller.signal,
    });
    return new Promise<Exchange>((resolve, reject) => {
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error instanceof TeamError ? error : new TeamError(timedOut || controller.signal.aborted ? 'budget_exhausted' : 'network_unavailable'));
      };
      request.once('response', (res) => {
        settled = true;
        res.once('end', cleanup);
        res.once('close', cleanup);
        resolve({ res, cleanup });
      });
      request.once('error', fail);
      if (options.body) {
        void this.writeBody(request, options.body, sourceController.signal, options.signal).catch((error) => {
          if (!settled) { request.destroy(); fail(error); }
        });
      } else request.end();
    });
  }

  private async writeBody(request: http.ClientRequest, body: AsyncIterable<Uint8Array>, local: AbortSignal, external?: AbortSignal): Promise<void> {
    for await (const chunk of body) {
      if (local.aborted || external?.aborted) throw new TeamError('budget_exhausted');
      if (!request.write(chunk)) await this.drain(request, local);
    }
    request.end();
  }
  private drain(request: http.ClientRequest, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = () => { signal.removeEventListener('abort', aborted); request.off('drain', drained); request.off('close', closed); };
      const drained = () => { done(); resolve(); };
      const closed = () => { done(); reject(new TeamError('network_unavailable')); };
      const aborted = () => { done(); reject(new TeamError('budget_exhausted')); };
      request.once('drain', drained);
      request.once('close', closed);
      signal.addEventListener('abort', aborted, { once: true });
    });
  }

  private async json(res: IncomingMessage, cleanup: () => void): Promise<Record<string, unknown>> {
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of res) {
        size += chunk.byteLength;
        if (size > JSON_LIMIT) throw new TeamError('response_too_large');
        chunks.push(chunk);
      }
      let body: Record<string, unknown>;
      try { body = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))); }
      catch { throw new TeamError('invalid_response'); }
      const status = res.statusCode ?? 0;
      if (status < 200 || status >= 300) throw errorCode(status, body);
      return body;
    } catch (error) {
      if (error instanceof TeamError) throw error;
      throw new TeamError('network_unavailable');
    } finally { cleanup(); }
  }

  private async failure(res: IncomingMessage, cleanup: () => void): Promise<never> {
    await this.json(res, cleanup);
    throw new TeamError('invalid_response');
  }

  async putAsset(path: string, filePath: string, options: PutAssetOptions): Promise<AssetMetadata> {
    const normalized = assetPath(path);
    if (typeof options.hash !== 'string' || !HASH_PATTERN.test(options.hash)) throw new TeamError('invalid_hash');
    if (!Number.isSafeInteger(options.size) || options.size < 0 || options.size > MAX_ASSET_BYTES) throw new TeamError('invalid_size');
    if (typeof options.mediaType !== 'string' || !MEDIA_TYPE_PATTERN.test(options.mediaType)) throw new TeamError('invalid_media_type');
    if (!Number.isSafeInteger(options.expectedVersion) || options.expectedVersion < 0) throw new TeamError('invalid_version');
    const info = await stat(filePath);
    if (!info.isFile() || info.size !== options.size) throw new TeamError('local_changed');
    const extra: Record<string, string> = {
      'content-length': String(options.size),
      'content-type': options.mediaType,
      'if-match': String(options.expectedVersion),
    };
    if (options.clientId !== undefined) extra['x-vibe-client-id'] = options.clientId;
    const source = createReadStream(filePath);
    try {
      const { res, cleanup } = await this.exchange(this.path(normalized), {
        method: 'PUT',
        headers: this.headers(extra),
        body: source,
        deadline: options.deadline,
        signal: options.signal,
      });
      const result = metadata(await this.json(res, cleanup), normalized);
      if (result.hash !== options.hash || result.size !== options.size) throw new TeamError('local_changed');
      return result;
    } catch (error) {
      source.destroy();
      throw error;
    }
  }

  async getAsset(path: string, options: AssetRequestOptions & { version?: number; inline?: boolean } = {}): Promise<AssetDownload> {
    const normalized = assetPath(path);
    const query = new URLSearchParams();
    if (options.version !== undefined) {
      if (!Number.isSafeInteger(options.version) || options.version < 1) throw new TeamError('invalid_version');
      query.set('version', String(options.version));
    }
    if (options.inline) query.set('inline', '1');
    const suffix = query.size ? `?${query.toString()}` : '';
    const { res, cleanup } = await this.exchange(`${this.path(normalized)}${suffix}`, {
      method: 'GET', headers: this.headers(), deadline: options.deadline, signal: options.signal,
    });
    const status = res.statusCode ?? 0;
    if (status < 200 || status >= 300) return this.failure(res, cleanup);
    const length = res.headers['content-length'];
    const type = res.headers['content-type'];
    const etag = res.headers.etag;
    const version = typeof etag === 'string' ? /^"(0|[1-9][0-9]*)"$/u.exec(etag)?.[1] : undefined;
    if (typeof length !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > MAX_ASSET_BYTES) {
      res.destroy(); cleanup();
      throw new TeamError('invalid_response');
    }
    if (typeof type !== 'string' || !type || version === undefined) {
      res.destroy(); cleanup();
      throw new TeamError('invalid_response');
    }
    return { body: res, version: Number(version), size: Number(length), mediaType: type, headers: res.headers };
  }

  async deleteAsset(path: string, options: WriteAssetOptions): Promise<AssetMetadata> {
    const normalized = assetPath(path);
    if (!Number.isSafeInteger(options.expectedVersion) || options.expectedVersion < 1) throw new TeamError('invalid_version');
    const extra: Record<string, string> = { 'if-match': String(options.expectedVersion) };
    if (options.clientId !== undefined) extra['x-vibe-client-id'] = options.clientId;
    const { res, cleanup } = await this.exchange(this.path(normalized), {
      method: 'DELETE', headers: this.headers(extra), deadline: options.deadline, signal: options.signal,
    });
    return metadata(await this.json(res, cleanup), normalized, true);
  }

  async restoreAsset(path: string, version: number, options: WriteAssetOptions): Promise<AssetMetadata> {
    const normalized = assetPath(path);
    if (!Number.isSafeInteger(version) || version < 1) throw new TeamError('invalid_version');
    if (!Number.isSafeInteger(options.expectedVersion) || options.expectedVersion < 0) throw new TeamError('invalid_version');
    const body = Buffer.from(JSON.stringify({ version }));
    const extra: Record<string, string> = {
      'content-type': 'application/json',
      'content-length': String(body.byteLength),
      'if-match': String(options.expectedVersion),
    };
    if (options.clientId !== undefined) extra['x-vibe-client-id'] = options.clientId;
    const { res, cleanup } = await this.exchange(`${this.path(normalized)}/restore`, {
      method: 'POST', headers: this.headers(extra), body: (async function* () { yield body; })(), deadline: options.deadline, signal: options.signal,
    });
    return metadata(await this.json(res, cleanup), normalized);
  }

  async assetHistory(path: string, options: AssetRequestOptions = {}): Promise<AssetHistoryEntry[]> {
    const normalized = assetPath(path);
    const { res, cleanup } = await this.exchange(`${this.path(normalized)}?history=1`, {
      method: 'GET', headers: this.headers(), deadline: options.deadline, signal: options.signal,
    });
    const body = await this.json(res, cleanup);
    if (body.path !== normalized || !Array.isArray(body.versions)) throw new TeamError('invalid_response');
    return body.versions.map(historyEntry).sort((a, b) => a.version - b.version);
  }

  async assetChanges(since: number, limit = 200, options: AssetRequestOptions = {}): Promise<AssetFeed> {
    if (!Number.isSafeInteger(since) || since < 0) throw new TeamError('invalid_cursor');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new TeamError('invalid_limit');
    const path = `/workspaces/${encodeURIComponent(this.workspaceId)}/asset-changes?since=${since}&limit=${limit}`;
    const { res, cleanup } = await this.exchange(path, {
      method: 'GET', headers: this.headers(), deadline: options.deadline, signal: options.signal,
    });
    const body = await this.json(res, cleanup);
    if (!Array.isArray(body.changes)) throw new TeamError('invalid_response');
    const headSeq = nonNegative(body.headSeq, 'headSeq');
    try { validateAssetChanges(since, body.changes as AssetChange[]); }
    catch { throw new TeamError('invalid_response'); }
    return { changes: body.changes, headSeq };
  }
}
