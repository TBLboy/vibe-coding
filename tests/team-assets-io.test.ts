import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { hashContent } from '../shared/team-contracts/manifest.ts';
import { MAX_ASSET_BYTES } from '../shared/team-contracts/limits.ts';
import { AssetClient } from '../runtime/workbench/asset-client.ts';
import { emptyAssetManifest, parseAssetManifest, serializeAssetManifest, setAssetEntry, removeAssetEntry, assetEntry, loadAssetManifest, saveAssetManifest } from '../runtime/workbench/asset-manifest.ts';
import { TeamError } from '../runtime/workbench/client.ts';
import { SafeFiles } from '../runtime/workbench/files.ts';

const KEY = 'K'.repeat(32);

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(join(tmpdir(), 'asset-io-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const put = async (root: string, rel: string, data: string | Uint8Array) => {
  const full = join(root, ...rel.split('/'));
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, data);
};

test('SafeFiles hashes, copies and writes streams without a whole-file read', async (t) => {
  const root = await fixture(t);
  const data = Buffer.alloc(17 * 1024 * 1024, 0x5a);
  await put(root, '.vibe/docs/large.bin', data);
  const files = new SafeFiles(root);
  await assert.rejects(() => files.read('.vibe/docs/large.bin'), /streaming/);
  const hashed = await files.hash('.vibe/docs/large.bin');
  assert.equal(hashed?.hash, hashContent(data));
  assert.equal(hashed?.size, data.byteLength);
  const copied = await files.copy('.vibe/docs/large.bin', '.vibe/docs/copied.bin', { expectedHash: hashed!.hash });
  assert.equal(copied?.hash, hashContent(data));
  assert.deepEqual(await readFile(join(root, '.vibe/docs/copied.bin')), data);
  const opened = await files.openRead('.vibe/docs/large.bin');
  assert.ok(opened);
  let streamed = 0;
  for await (const chunk of opened.stream) streamed += chunk.byteLength;
  assert.equal(streamed, data.byteLength);
  assert.ok(!(await readdir(join(root, '.vibe/docs'))).some((name) => name.startsWith('.tmp-')));
});

test('writeStream validates hash and size before replacing the target', async (t) => {
  const root = await fixture(t);
  await put(root, '.vibe/docs/target.bin', 'old');
  const files = new SafeFiles(root);
  await assert.rejects(
    () => files.writeStream('.vibe/docs/target.bin', Readable.from([Buffer.from('new')]), { expectedHash: hashContent('old') }),
    /hash mismatch/,
  );
  assert.equal((await readFile(join(root, '.vibe/docs/target.bin'))).toString(), 'old');
  assert.deepEqual((await readdir(join(root, '.vibe/docs'))).sort(), ['target.bin']);
  const result = await files.writeStream('.vibe/docs/target.bin', Readable.from([Buffer.from('new')]), {
    expectedHash: hashContent('new'),
    expectedSize: 3,
  });
  assert.equal(result.hash, hashContent('new'));
  assert.equal((await readFile(join(root, '.vibe/docs/target.bin'))).toString(), 'new');
  assert.ok((await stat(join(root, '.vibe/docs/target.bin'))).isFile());
});

test('asset manifest round-trips deterministically and rejects corrupt or out-of-scope data', () => {
  const a = setAssetEntry(emptyAssetManifest(), '.vibe/docs/b.pdf', { version: 2, hash: hashContent('b'), size: 1, mtimeMs: 2.5 });
  const b = setAssetEntry(a, '.vibe/docs/a.bin', { version: 1, hash: hashContent('a'), size: 1, mtimeMs: 1 });
  const text = serializeAssetManifest(b);
  assert.ok(text.indexOf('.vibe/docs/a.bin') < text.indexOf('.vibe/docs/b.pdf'));
  const parsed = parseAssetManifest(text);
  assert.deepEqual(parsed, b);
  assert.deepEqual(assetEntry(parsed, '.vibe/docs/b.pdf'), { version: 2, hash: hashContent('b'), size: 1, mtimeMs: 2.5 });
  assert.deepEqual(removeAssetEntry(parsed, '.vibe/docs/a.bin').entries, { '.vibe/docs/b.pdf': b.entries['.vibe/docs/b.pdf'] });
  assert.throws(() => parseAssetManifest('{'), /asset-manifest/);
  assert.throws(() => parseAssetManifest(JSON.stringify({ schemaVersion: 1, cursor: 0, entries: { '.vibe/progress.md': { version: 1, hash: hashContent('x'), size: 1, mtimeMs: 1 } } })), /asset-manifest/);
  assert.throws(() => parseAssetManifest(JSON.stringify({ schemaVersion: 1, cursor: 0, entries: { '.vibe/docs/x': { version: 1, hash: hashContent('x'), size: MAX_ASSET_BYTES + 1, mtimeMs: 1 } } })), /asset-manifest/);
});

test('a corrupt asset manifest falls back to empty without removing local assets', async (t) => {
  const root = await fixture(t), state = join(root, 'state');
  await put(root, '.vibe/docs/report.pdf', Uint8Array.from([1, 2, 3]));
  const manifest = setAssetEntry(emptyAssetManifest(), '.vibe/docs/report.pdf', { version: 1, hash: hashContent(Uint8Array.from([1, 2, 3])), size: 3, mtimeMs: 1 });
  await saveAssetManifest(state, manifest);
  assert.deepEqual(await loadAssetManifest(state), { manifest, warning: null });
  await put(root, 'state/asset-manifest.json', '{not json');
  const loaded = await loadAssetManifest(state);
  assert.deepEqual(loaded.manifest, emptyAssetManifest());
  assert.match(loaded.warning ?? '', /corrupt/);
  assert.deepEqual(await readFile(join(root, '.vibe/docs/report.pdf')), Buffer.from([1, 2, 3]));
});

test('asset client streams raw upload/download and preserves If-Match, length and client headers', async (t) => {
  const root = await fixture(t);
  const large = Buffer.alloc(17 * 1024 * 1024, 0x3c);
  const largePath = join(root, 'large.pdf');
  await writeFile(largePath, large);
  const small = Buffer.from('bad');
  const smallPath = join(root, 'small.pdf');
  await writeFile(smallPath, small);
  const download = Buffer.alloc(2 * 1024 * 1024, 0x7e);
  const state: {
    put?: { path: string; headers: http.IncomingHttpHeaders; body: Buffer };
    restore?: { path: string; headers: http.IncomingHttpHeaders; body: unknown };
    delete?: { path: string; headers: http.IncomingHttpHeaders };
  } = {};
  const prefix = '/api/workspaces/ws_1/assets/';
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://x'), pathname = url.pathname;
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: { code: 'unauthenticated' } });
    const decode = (value: string) => decodeURIComponent(value.slice(prefix.length));
    if (req.method === 'PUT' && pathname.startsWith(prefix)) {
      const path = decode(pathname);
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        if (req.headers['if-match'] === '999') return send(409, { error: { code: 'conflict', details: { currentVersion: 1, currentHash: hashContent('old'), currentSize: 3, currentMediaType: 'application/pdf' } } });
        state.put = { path, headers: req.headers, body };
        send(200, { path, version: 2, hash: hashContent(body), size: body.length, mediaType: req.headers['content-type'], seq: 4 });
      });
      return;
    }
    if (req.method === 'POST' && pathname.startsWith(prefix) && pathname.endsWith('/restore')) {
      const path = decode(pathname.slice(0, -'/restore'.length));
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        state.restore = { path, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) };
        send(200, { path, version: 4, hash: hashContent('restored'), size: 8, mediaType: 'application/pdf', seq: 7 });
      });
      return;
    }
    if (req.method === 'DELETE' && pathname.startsWith(prefix)) {
      const path = decode(pathname);
      req.resume();
      req.on('end', () => {
        state.delete = { path, headers: req.headers };
        send(200, { path, version: 3, hash: null, size: null, mediaType: null, seq: 6 });
      });
      return;
    }
    if (req.method === 'GET' && pathname.endsWith('/asset-changes')) {
      const since = Number(url.searchParams.get('since'));
      return send(200, {
        changes: [{ seq: since + 1, path: '.vibe/docs/report.pdf', op: 'upsert', version: 2, hash: hashContent(download), size: download.length, mediaType: 'application/pdf' }],
        headSeq: since + 1,
      });
    }
    if (req.method === 'GET' && pathname.startsWith(prefix)) {
      const path = decode(pathname);
      if (path.endsWith('unsupported.bin')) return send(405, { error: { code: 'method_not_allowed' } });
      if (url.searchParams.get('history') === '1') {
        return send(200, {
          path,
          versions: [
            { version: 1, op: 'upsert', hash: hashContent('old'), size: 3, mediaType: 'application/pdf', at: '2026-01-01T00:00:00.000Z', seq: 4 },
            { version: 2, op: 'delete', hash: null, size: null, mediaType: null, at: '2026-01-02T00:00:00.000Z', seq: 5 },
          ],
        });
      }
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-length': String(download.length),
        etag: '"2"',
        'x-content-type-options': 'nosniff',
      });
      res.end(download);
      return;
    }
    send(404, { error: { code: 'not_found' } });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const client = new AssetClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, KEY, 'ws_1');

  const written = await client.putAsset('.vibe/docs/report.pdf', largePath, {
    hash: hashContent(large), size: large.length, mediaType: 'application/pdf', expectedVersion: 1, clientId: 'client-1',
  });
  assert.equal(written.version, 2);
  assert.equal(state.put?.path, '.vibe/docs/report.pdf');
  assert.equal(state.put?.headers['content-length'], String(large.length));
  assert.equal(state.put?.headers['if-match'], '1');
  assert.equal(state.put?.headers['x-vibe-client-id'], 'client-1');
  assert.equal(state.put?.headers['content-type'], 'application/pdf');
  assert.equal(state.put?.body.length, large.length);
  assert.equal(hashContent(state.put!.body), hashContent(large));

  const got = await client.getAsset('.vibe/docs/report.pdf');
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of got.body) { received += chunk.byteLength; chunks.push(chunk as Buffer); }
  assert.equal(got.version, 2);
  assert.equal(got.size, download.length);
  assert.equal(got.mediaType, 'application/pdf');
  assert.equal(received, download.length);
  assert.equal(hashContent(Buffer.concat(chunks)), hashContent(download));

  const history = await client.assetHistory('.vibe/docs/report.pdf');
  assert.deepEqual(history.map((entry) => [entry.version, entry.op]), [[1, 'upsert'], [2, 'delete']]);
  const deleted = await client.deleteAsset('.vibe/docs/report.pdf', { expectedVersion: 2, clientId: 'client-1' });
  assert.equal(deleted.version, 3);
  assert.equal(deleted.hash, null);
  assert.equal(state.delete?.headers['if-match'], '2');
  const restored = await client.restoreAsset('.vibe/docs/report.pdf', 1, { expectedVersion: 2, clientId: 'client-1' });
  assert.equal(restored.version, 4);
  assert.deepEqual(state.restore?.body, { version: 1 });
  assert.equal(state.restore?.headers['if-match'], '2');
  const feed = await client.assetChanges(5, 200);
  assert.equal(feed.headSeq, 6);
  assert.equal((feed.changes[0] as { seq: number }).seq, 6);

  await assert.rejects(
    () => client.putAsset('.vibe/docs/error.pdf', smallPath, { hash: hashContent(small), size: small.length, mediaType: 'application/pdf', expectedVersion: 999 }),
    (error: unknown) => error instanceof TeamError && error.status === 409 && error.code === 'conflict' && (error.details as { currentVersion: number }).currentVersion === 1,
  );
  await assert.rejects(
    () => client.getAsset('.vibe/docs/unsupported.bin'),
    (error: unknown) => error instanceof TeamError && error.status === 405,
  );
  await assert.rejects(
    () => client.assetChanges(0, 200, { deadline: Date.now() - 1 }),
    (error: unknown) => error instanceof TeamError && error.code === 'budget_exhausted',
  );
});
