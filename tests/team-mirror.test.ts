import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { hashContent } from '../shared/team-contracts/manifest.ts';
import { connectWorkspace } from '../runtime/workbench/binding.ts';
import { TeamMirror } from '../runtime/workbench/mirror.ts';
import { getConflict, listConflicts } from '../runtime/workbench/conflicts.ts';
import { boundStateDir } from '../runtime/workbench/device-state.ts';
import { workbenchOperation } from '../runtime/workbench/api.ts';

const KEY = 'K'.repeat(32);

async function fixture(t: { after(fn: () => Promise<void>): void }, options: { delayMs?: number; putDelayMs?: number; pageLimit?: number; failSince?:number } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'mir-'));
  const saved = process.env.VIBE_STATE_HOME;
  process.env.VIBE_STATE_HOME = join(base, 'cfg');
  const root = join(base, 'proj');
  await mkdir(root);
  const docs = new Map<string, { version: number; content: string | null }>();
  const changes: any[] = [];
  let archived = false, failedPage=false;
  const pullLimits: number[] = [];
  const put = (path: string, content: string | null) => {
    const version = (docs.get(path)?.version ?? 0) + 1;
    docs.set(path, { version, content });
    changes.push({ seq: changes.length + 1, path, op: content === null ? 'delete' : 'upsert', version, ...(content === null ? {} : { hash: hashContent(content), content }) });
    return version;
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    const send = (s: number, b: unknown) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.headers.authorization !== 'Bearer ' + KEY) return send(401, { error: {} });
      if (archived) return send(410, { error: { code: 'workspace_archived' } });
      const p = url.pathname, prefix = '/api/workspaces/ws_1/documents/';
      if (p === '/api/connect') return send(200, { workspace: { id: 'ws_1', name: 'W', type: 'engineering-dev' } });
      if (p === '/api/workspaces/ws_1/changes') {
        const since = Number(url.searchParams.get('since'));
        if(!failedPage&&options.failSince===since){failedPage=true;return send(503,{error:{}});}
        const requested = Number(url.searchParams.get('limit') ?? 200);
        const requestedLimit = Number.isSafeInteger(requested) && requested > 0 ? requested : 200;
        pullLimits.push(requestedLimit);
        const page=changes.filter(c=>c.seq>since).slice(0,Math.min(requestedLimit,options.pageLimit??200)),nextSeq=page.at(-1)?.seq??since;
        const reply = () => send(200, { changes: page, nextSeq, hasMore:nextSeq<changes.length });
        if (options.delayMs) setTimeout(reply, options.delayMs); else reply();
        return;
      }
      if (!p.startsWith(prefix)) return send(404, { error: {} });
      const path = decodeURIComponent(p.slice(prefix.length));
      const d = docs.get(path);
      if (req.method === 'GET') {
        if (!d) return send(404, { error: {} });
        return send(200, { path, version: d.version, hash: d.content === null ? null : hashContent(d.content), content: d.content });
      }
      const cur = d?.version ?? 0;
      if (Number(req.headers['if-match']) !== cur) return send(409, { error: { details: { currentVersion: cur } } });
      const content = req.method === 'DELETE' ? null : JSON.parse(body).content;
      const version = put(path, content);
      const reply = () => send(200, { version, hash: content === null ? null : hashContent(content) });
      if (options.putDelayMs) setTimeout(reply, options.putDelayMs); else reply();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.closeAllConnections(); server.close(); if (saved === undefined) delete process.env.VIBE_STATE_HOME; else process.env.VIBE_STATE_HOME = saved; await rm(base, { recursive: true, force: true }); });
  const serverUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  await connectWorkspace(root, { serverUrl, key: KEY });
  const local = async (rel: string) => readFile(join(root, ...rel.split('/')), 'utf8');
  const write = async (rel: string, text: string) => { const f = join(root, ...rel.split('/')); await mkdir(join(f, '..'), { recursive: true }); await writeFile(f, text); };
  return { root, docs, put, local, write, pullLimits, setArchived: (v: boolean) => { archived = v; }, mirror: new TeamMirror(root, { budgetMs: 5000 }) };
}

test('first merge: cloud-only downloads, local-only uploads, nothing conflicts', async (t) => {
  const h = await fixture(t);
  h.put('AGENTS.md', 'cloud rules');
  h.put('.vibe/progress.md', 'p1');
  await h.write('.vibe/docs/local.md', 'mine');
  const r = await h.mirror.sync(true);
  assert.equal(r.ok, true, String(r.lastError));
  assert.equal(await h.local('AGENTS.md'), 'cloud rules');
  assert.equal(await h.local('.vibe/progress.md'), 'p1');
  assert.equal(h.docs.get('.vibe/docs/local.md')?.content, 'mine');
  assert.equal(r.conflicts, 0);
});

test('same path, different content: cloud lands on the path, local goes to the device conflict store', async (t) => {
  const h = await fixture(t);
  h.put('AGENTS.md', 'cloud');
  await h.write('AGENTS.md', 'local');
  const r = await h.mirror.sync(true);
  assert.equal(r.ok, false, 'unresolved conflicts require attention');
  assert.equal(r.transportOk, true, String(r.lastError));
  assert.equal(r.needsAttention, true);
  assert.equal(r.lastError, null);
  assert.equal(await h.local('AGENTS.md'), 'cloud');
  const list = await listConflicts(await boundStateDir(await (await import('node:fs/promises')).realpath(h.root)));
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'both_modified');
  assert.equal(list[0].local, 'local');
  assert.equal(r.conflicts, 1);
  assert.deepEqual(await readdir(h.root), ['AGENTS.md']);
});

test('preexisting conflict stays visible until both current sides reconverge', async (t) => {
  const h = await fixture(t);
  h.put('AGENTS.md', 'cloud');
  await h.write('AGENTS.md', 'local snapshot');
  assert.equal((await h.mirror.sync(true)).conflicts, 1);
  assert.equal((await h.mirror.sync(true)).conflicts, 1);

  h.put('AGENTS.md', 'merged current');
  await h.write('AGENTS.md', 'merged current');
  const converged = await h.mirror.sync(true);
  assert.equal(converged.ok, true, String(converged.lastError));
  assert.equal(converged.conflicts, 0);
  assert.equal(await h.local('AGENTS.md'), 'merged current');

  const dir = join(await boundStateDir(h.root), 'recoveries');
  const values = await Promise.all((await readdir(dir)).map(async name => JSON.parse(await readFile(join(dir, name), 'utf8')).local));
  assert.deepEqual(values, ['local snapshot']);
});

test('preexisting conflict clears when local content is uploaded unchanged', async (t) => {
  const h = await fixture(t);
  h.put('AGENTS.md', 'cloud');
  await h.write('AGENTS.md', 'local snapshot');
  assert.equal((await h.mirror.sync(true)).conflicts, 1);

  await h.write('AGENTS.md', 'local snapshot');
  const converged = await h.mirror.sync(true);
  assert.equal(converged.ok, true, String(converged.lastError));
  assert.equal(converged.conflicts, 0);
  assert.equal(h.docs.get('AGENTS.md')?.content, 'local snapshot');
});

test('deletes propagate both ways', async (t) => {
  const h = await fixture(t);
  h.put('.vibe/docs/a.md', 'a');
  h.put('.vibe/docs/b.md', 'b');
  assert.equal((await h.mirror.sync(true)).ok, true);
  await rm(join(h.root, '.vibe', 'docs', 'a.md'));
  h.put('.vibe/docs/b.md', null);
  const r = await h.mirror.sync(true);
  assert.equal(r.ok, true, String(r.lastError));
  assert.equal(h.docs.get('.vibe/docs/a.md')?.content, null);
  await assert.rejects(() => h.local('.vibe/docs/b.md'));
  assert.equal(r.conflicts, 0);
});

test('an archived workspace (410) halts automatic sync until forced', async (t) => {
  const h = await fixture(t);
  h.put('AGENTS.md', 'x');
  assert.equal((await h.mirror.sync(true)).ok, true);
  h.setArchived(true);
  const r = await h.mirror.sync(true);
  assert.equal(r.ok, false);
  assert.equal(r.halted, 'workspace_archived');
  h.setArchived(false);
  assert.equal((await h.mirror.sync()).ok, false);
  assert.equal((await h.mirror.sync(true)).ok, true);
});

test('a slow server still syncs within the default budget', async (t) => {
  const h = await fixture(t, { delayMs: 2000 });
  h.put('AGENTS.md', 'slow cloud');
  const result = await new TeamMirror(h.root).sync(true);
  assert.equal(result.ok, true, String(result.lastError));
  assert.equal(await h.local('AGENTS.md'), 'slow cloud');
});

test('pull uses bounded pages so progress can checkpoint within the daemon budget', async (t) => {
  const h = await fixture(t);
  for (let i = 0; i < 30; i++) h.put(`.vibe/docs/${String(i).padStart(2, '0')}.md`, `remote ${i}`);
  const result = await h.mirror.sync(true);
  assert.equal(result.ok, true, String(result.lastError));
  assert.equal(result.cursor, 30);
  assert.deepEqual(h.pullLimits, [25, 25]);
});


test('refinement: repeated conflicts and edits before resolution are protected',async t=>{
 const h=await fixture(t);h.put('AGENTS.md','remote0');await h.write('AGENTS.md','localA');const first=await h.mirror.sync(true);assert.equal(first.ok,false);assert.equal(first.transportOk,true);
 h.put('AGENTS.md','remote1');await h.write('AGENTS.md','localB');const second=await h.mirror.sync(true);assert.equal(second.ok,false);assert.equal(second.transportOk,true);
 await h.write('AGENTS.md','localC');const r=await h.mirror.resolveConflict('AGENTS.md','keep_remote',undefined);assert.equal(r.status,'resolved');assert.equal(await h.local('AGENTS.md'),'remote1');
 const dir=join(await boundStateDir(h.root),'recoveries');const values=await Promise.all((await readdir(dir)).map(async n=>JSON.parse(await readFile(join(dir,n),'utf8')).local));assert.deepEqual(values.sort(),['localB','localC']);
});

test('refinement: invalid local bytes are not overwritten on pull and cursor does not advance',async t=>{
 const h=await fixture(t);h.put('AGENTS.md','initial');assert.equal((await h.mirror.sync(true)).ok,true);const before=h.mirror.status().cursor;
 const bytes=Buffer.from([255,254,128]);await writeFile(join(h.root,'AGENTS.md'),bytes);h.put('AGENTS.md','new');const r=await h.mirror.sync(true);assert.equal(r.ok,false);assert.equal(r.cursor,before);assert.deepEqual(await readFile(join(h.root,'AGENTS.md')),bytes);
});


test('refinement: interrupted page persists only applied cursor and never pushes stale local state',async t=>{
 const h=await fixture(t,{pageLimit:2,failSince:2});h.put('AGENTS.md','one');h.put('AGENTS.md','two');h.put('AGENTS.md',null);h.put('AGENTS.md','four');
 const first=await h.mirror.sync(true);assert.equal(first.ok,false);assert.equal(first.cursor,2);assert.equal(await h.local('AGENTS.md'),'two');assert.equal(h.docs.get('AGENTS.md')?.version,4);
 const restarted=new TeamMirror(h.root);assert.equal((await restarted.sync(true)).ok,true);assert.equal(await h.local('AGENTS.md'),'four');assert.equal(restarted.status().cursor,4);assert.equal(h.docs.get('AGENTS.md')?.version,4);
});

test('refinement: failure to create recovery leaves new local edit and prior cursor intact',async t=>{
 const h=await fixture(t);h.put('AGENTS.md','r1');await h.write('AGENTS.md','a');const seeded=await h.mirror.sync(true);assert.equal(seeded.ok,false);assert.equal(seeded.transportOk,true);const before=h.mirror.status().cursor;
 const dir=await boundStateDir(h.root);await writeFile(join(dir,'recoveries'),'blocked directory');await h.write('AGENTS.md','b');h.put('AGENTS.md','r2');
 const r=await h.mirror.sync(true);assert.equal(r.ok,false);assert.equal(r.cursor,before);assert.equal(await h.local('AGENTS.md'),'b');assert.equal((await listConflicts(dir))[0].local,'a');
});


test('budget exhaustion checkpoints progress and retries immediately on the next call', async t => {
  const h = await fixture(t, { delayMs: 30 });
  h.put('AGENTS.md', 'one');
  h.put('.vibe/progress.md', 'two');
  const mirror = new TeamMirror(h.root, { budgetMs: 5 });
  const first = await mirror.sync(true);
  assert.equal(first.transportOk, true);
  assert.equal(first.lastError, 'budget_exhausted');
  assert.equal(first.phase, 'pull');
  const second = await mirror.sync(false, undefined, 2_000);
  assert.equal(second.ok, true, String(second.lastError));
  assert.equal(second.cursor, 2);
  assert.equal(second.phase, 'complete');
  assert.equal(second.pending, 0);
});

test('push budget reports the real remaining backlog', async t => {
  const h = await fixture(t, { putDelayMs: 70 });
  for (let i = 0; i < 4; i++) await h.write(`.vibe/docs/${i}.md`, `file ${i}`);
  const result = await new TeamMirror(h.root, { budgetMs: 100 }).sync(true);
  assert.equal(result.transportOk, true);
  assert.equal(result.lastError, 'budget_exhausted');
  assert.equal(result.phase, 'push');
  assert.equal(result.pendingTotal, 4);
  assert.ok(result.pendingProcessed >= 1 && result.pendingProcessed < 4, JSON.stringify(result));
  assert.equal(result.pending, result.pendingTotal - result.pendingProcessed);
});

test('resolve-batch completes all decisions under one operation', async t => {
  const h = await fixture(t);
  h.put('.vibe/docs/a.md', 'remote a');
  h.put('.vibe/docs/b.md', 'remote b');
  await h.write('.vibe/docs/a.md', 'local a');
  await h.write('.vibe/docs/b.md', 'local b');
  const first = await h.mirror.sync(true);
  assert.equal(first.transportOk, true);
  assert.equal(first.conflicts, 2);
  const batch = await workbenchOperation('resolve-batch', {
    workspaceRoot: h.root,
    conflicts: [
      { path: '.vibe/docs/a.md', resolution: 'keep_local' },
      { path: '.vibe/docs/b.md', resolution: 'keep_local' },
    ],
  });
  assert.equal(batch.result.complete, true);
  assert.equal(batch.result.remainingConflicts, 0);
  assert.equal(await h.local('.vibe/docs/a.md'), 'local a');
  assert.equal(await h.local('.vibe/docs/b.md'), 'local b');
});

type AssetFixture = Awaited<ReturnType<typeof assetFixture>>;
type AssetFixtureClient = Awaited<ReturnType<AssetFixture['client']>>;

async function assetFixture(t: { after(fn: () => Promise<void>): void }) {
  const base = await mkdtemp(join(tmpdir(), 'assetmir-'));
  const saved = process.env.VIBE_STATE_HOME;
  process.env.VIBE_STATE_HOME = join(base, 'cfg');
  const docs = new Map<string, { version: number; content: string | null }>();
  const changes: any[] = [];
  const assets = new Map<string, { version: number; bytes: Buffer; mediaType: string; deleted: boolean }>();
  const assetVersions = new Map<string, Map<number, Buffer>>();
  const assetHistory = new Map<string, Array<{ version: number; op: 'upsert' | 'delete'; hash: string | null; size: number | null; mediaType: string | null; at: string; seq: number }>>();
  const assetChanges: any[] = [];
  let assetGets = 0, rejectAssetPut: number | null = null, assetFeedStatus: number | null = null;
  const seqOfAsset = () => assetChanges.at(-1)?.seq ?? 0;
  const storeAsset = (path: string, bytes: Buffer, mediaType: string) => {
    const current = assets.get(path), version = (current?.version ?? 0) + 1, seq = seqOfAsset() + 1;
    assets.set(path, { version, bytes, mediaType, deleted: false });
    const versions = assetVersions.get(path) ?? new Map<number, Buffer>();
    versions.set(version, bytes);
    assetVersions.set(path, versions);
    const entry = { version, op: 'upsert' as const, hash: hashContent(bytes), size: bytes.length, mediaType, at: new Date(version * 1000).toISOString(), seq };
    assetHistory.set(path, [...(assetHistory.get(path) ?? []), entry]);
    assetChanges.push({ seq, path, op: 'upsert', version, hash: entry.hash, size: entry.size, mediaType });
    return { ...entry, path };
  };
  const deleteServerAsset = (path: string) => {
    const current = assets.get(path);
    if (!current || current.deleted) return null;
    const version = current.version + 1, seq = seqOfAsset() + 1;
    assets.set(path, { version, bytes: Buffer.alloc(0), mediaType: current.mediaType, deleted: true });
    const entry = { version, op: 'delete' as const, hash: null, size: null, mediaType: null, at: new Date(version * 1000).toISOString(), seq };
    assetHistory.set(path, [...(assetHistory.get(path) ?? []), entry]);
    assetChanges.push({ seq, path, op: 'delete', version });
    return entry;
  };
  const putDoc = (path: string, content: string | null) => {
    const version = (docs.get(path)?.version ?? 0) + 1, seq = changes.length + 1;
    docs.set(path, { version, content });
    changes.push({ seq, path, op: content === null ? 'delete' : 'upsert', version, ...(content === null ? {} : { hash: hashContent(content), content }) });
    return version;
  };
  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url!, 'http://x'), pathname = url.pathname;
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(body));
      };
      const raw = async () => { const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk as Buffer); return Buffer.concat(chunks); };
      if (pathname === '/api/connect' && req.method === 'POST') return send(200, { workspace: { id: 'ws_1', name: 'W', type: 'engineering-dev' } });
      if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: { code: 'unauthenticated' } });
      const assetPrefix = '/api/workspaces/ws_1/assets/';
      const documentPrefix = '/api/workspaces/ws_1/documents/';
      const decode = (value: string) => decodeURIComponent(value);
      if (pathname === '/api/workspaces/ws_1/asset-changes' && req.method === 'GET') {
        if (assetFeedStatus !== null) return send(assetFeedStatus, { error: { code: 'unsupported' } });
        const since = Number(url.searchParams.get('since') ?? 0), limit = Number(url.searchParams.get('limit') ?? 200);
        const page = assetChanges.filter((change) => change.seq > since).slice(0, limit);
        return send(200, { changes: page, headSeq: seqOfAsset() });
      }
      if (pathname.startsWith(assetPrefix) && req.method === 'POST' && pathname.endsWith('/restore')) {
        const path = decode(pathname.slice(assetPrefix.length, -'/restore'.length)), current = assets.get(path), expected = Number(req.headers['if-match']);
        const body = JSON.parse((await raw()).toString());
        if (!current || current.deleted) return send(404, { error: { code: 'asset_not_found' } });
        if (expected !== current.version) return send(409, { error: { code: 'conflict', details: { currentVersion: current.version } } });
        const source = assetHistory.get(path)?.find((item) => item.version === body.version);
        if (!source) return send(404, { error: { code: 'asset_version_not_found' } });
        if (source.op === 'delete') return send(422, { error: { code: 'asset_version_deleted' } });
        const bytes = assetVersions.get(path)?.get(body.version)!;
        const stored = storeAsset(path, bytes, source.mediaType!);
        return send(200, { path, version: stored.version, hash: stored.hash, size: stored.size, mediaType: stored.mediaType, seq: stored.seq });
      }
      if (pathname.startsWith(assetPrefix) && req.method === 'PUT') {
        const path = decode(pathname.slice(assetPrefix.length));
        if (rejectAssetPut !== null) {
          await raw();
          return send(rejectAssetPut, { error: { code: rejectAssetPut === 413 ? 'asset_quota_exceeded' : 'asset_error', details: { quotaBytes: 3, usedBytes: 3, assetBytes: 1 } } });
        }
        const body = await raw(), current = assets.get(path), liveDoc = docs.get(path);
        if (liveDoc && liveDoc.content !== null) return send(409, { error: { code: 'path_kind_conflict' } });
        const expected = Number(req.headers['if-match']);
        if (current && !current.deleted && expected !== current.version) return send(409, { error: { code: 'conflict', details: { currentVersion: current.version, currentHash: current.bytes.length ? hashContent(current.bytes) : null, currentSize: current.bytes.length, currentMediaType: current.mediaType } } });
        if (current?.deleted && expected !== 0 && expected !== current.version) return send(409, { error: { code: 'conflict', details: { currentVersion: current.version } } });
        const stored = storeAsset(path, body, String(req.headers['content-type'] ?? 'application/octet-stream'));
        return send(200, { path, version: stored.version, hash: stored.hash, size: stored.size, mediaType: stored.mediaType, seq: stored.seq });
      }
      if (pathname.startsWith(assetPrefix) && req.method === 'DELETE') {
        const path = decode(pathname.slice(assetPrefix.length)), current = assets.get(path), expected = Number(req.headers['if-match']);
        if (!current || current.deleted) return send(404, { error: { code: 'asset_not_found' } });
        if (expected !== current.version) return send(409, { error: { code: 'conflict', details: { currentVersion: current.version } } });
        await raw();
        const deleted = deleteServerAsset(path)!;
        return send(200, { path, version: deleted.version, hash: null, size: null, mediaType: null, seq: deleted.seq });
      }
      if (pathname.startsWith(assetPrefix) && req.method === 'GET') {
        const path = decode(pathname.slice(assetPrefix.length)), versions = assetHistory.get(path);
        if (!versions) return send(404, { error: { code: 'asset_not_found' } });
        if (url.searchParams.get('history') === '1') return send(200, { path, versions });
        const current = assets.get(path);
        const requested = url.searchParams.get('version');
        if (requested !== null) {
          const version = Number(requested), entry = versions.find((item) => item.version === version);
          if (!entry) return send(404, { error: { code: 'asset_version_not_found' } });
          if (entry.op === 'delete') return send(410, { error: { code: 'asset_version_deleted' } });
          const bytes = assetVersions.get(path)?.get(version)!;
          assetGets++;
          res.writeHead(200, { 'content-type': entry.mediaType!, 'content-length': String(bytes.length), etag: `"${version}"`, 'x-content-type-options': 'nosniff' });
          return res.end(bytes);
        }
        if (!current || current.deleted) return send(404, { error: { code: 'asset_not_found' } });
        assetGets++;
        res.writeHead(200, { 'content-type': current.mediaType, 'content-length': String(current.bytes.length), etag: `"${current.version}"`, 'x-content-type-options': 'nosniff' });
        return res.end(current.bytes);
      }
      if (pathname.startsWith(documentPrefix)) {
        const path = decode(pathname.slice(documentPrefix.length)), current = docs.get(path), expected = Number(req.headers['if-match']);
        if (req.method === 'GET') {
          if (!current) return send(404, { error: { code: 'not_found' } });
          return send(200, { path, version: current.version, hash: current.content === null ? null : hashContent(current.content), content: current.content });
        }
        if (req.method === 'PUT') {
          const body = await raw();
          if (assets.get(path) && !assets.get(path)!.deleted) return send(409, { error: { code: 'path_kind_conflict' } });
          if (expected !== (current?.version ?? 0)) return send(409, { error: { code: 'conflict', details: { currentVersion: current?.version ?? 0 } } });
          const content = JSON.parse(body.toString()).content;
          const version = putDoc(path, content);
          return send(200, { version, hash: hashContent(content) });
        }
        if (req.method === 'DELETE') {
          if (!current || current.content === null) return send(404, { error: { code: 'not_found' } });
          if (expected !== current.version) return send(409, { error: { code: 'conflict', details: { currentVersion: current.version } } });
          const version = putDoc(path, null);
          return send(200, { version, hash: null });
        }
      }
      if (pathname === '/api/workspaces/ws_1/changes' && req.method === 'GET') {
        const since = Number(url.searchParams.get('since') ?? 0), limit = Number(url.searchParams.get('limit') ?? 200);
        const page = changes.filter((change) => change.seq > since).slice(0, limit), nextSeq = page.at(-1)?.seq ?? since;
        return send(200, { changes: page, nextSeq, hasMore: nextSeq < changes.length });
      }
      send(404, { error: { code: 'not_found' } });
    })().catch(() => res.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections(); server.close();
    if (saved === undefined) delete process.env.VIBE_STATE_HOME; else process.env.VIBE_STATE_HOME = saved;
    await rm(base, { recursive: true, force: true });
  });
  const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base, serverUrl,
    docs, assets,
    putDoc, storeAsset, deleteServerAsset,
    appendDocDelete: (path: string, version: number) => { changes.push({ seq: changes.length + 1, path, op: 'delete', version }); },
    assetGets: () => assetGets,
    rejectAssetPut: (status: number | null) => { rejectAssetPut = status; },
    assetFeedStatus: (status: number | null) => { assetFeedStatus = status; },
    async client(name: string) {
      const root = join(base, `proj-${name}`);
      await mkdir(root);
      await connectWorkspace(root, { serverUrl, key: KEY });
      return {
        root,
        mirror: new TeamMirror(root, { budgetMs: 20000, clientId: `client-${name}` }),
        async write(rel: string, data: string | Uint8Array) { const file = join(root, ...rel.split('/')); await mkdir(join(file, '..'), { recursive: true }); await writeFile(file, data); },
        async read(rel: string) { return readFile(join(root, ...rel.split('/'))); },
        async state() { return boundStateDir(await realpath(root)); },
      };
    },
  };
}

test('assets upload on one client, download on another and delete propagate', async (t) => {
  const h = await assetFixture(t), a = await h.client('a'), b = await h.client('b');
  const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0xff, 0x00]);
  await a.write('.vibe/docs/report.pdf', pdf);
  const uploaded = await a.mirror.syncAssets(undefined, 5000);
  assert.equal(uploaded.ok, true, String(uploaded.lastError));
  assert.equal(h.docs.size, 0);
  assert.deepEqual(h.assets.get('.vibe/docs/report.pdf')?.bytes, pdf);
  const downloaded = await b.mirror.syncAssets(undefined, 5000);
  assert.equal(downloaded.ok, true, String(downloaded.lastError));
  assert.deepEqual(await b.read('.vibe/docs/report.pdf'), pdf);
  h.deleteServerAsset('.vibe/docs/report.pdf');
  const afterDelete = await b.mirror.syncAssets(undefined, 5000);
  assert.equal(afterDelete.ok, true, String(afterDelete.lastError));
  await assert.rejects(() => b.read('.vibe/docs/report.pdf'), /ENOENT/);
});

test('binary conflict keeps the earliest local recovery and supports keep_local', async (t) => {
  const h = await assetFixture(t), a = await h.client('a'), b = await h.client('b');
  const original = Buffer.from([1, 2, 3, 255]), local = Buffer.from([4, 5, 6, 255]), remote = Buffer.from([7, 8, 9, 255]);
  await a.write('.vibe/docs/report.pdf', original);
  await a.mirror.syncAssets(undefined, 5000);
  await b.mirror.syncAssets(undefined, 5000);
  h.storeAsset('.vibe/docs/report.pdf', remote, 'application/pdf');
  await b.write('.vibe/docs/report.pdf', local);
  const conflicted = await b.mirror.syncAssets(undefined, 5000);
  assert.equal(conflicted.ok, false);
  assert.equal(conflicted.conflicts, 1);
  assert.deepEqual(await b.read('.vibe/docs/report.pdf'), remote);
  const documentPass = await b.mirror.sync(true);
  assert.equal(documentPass.transportOk, true, String(documentPass.lastError));
  assert.equal(documentPass.conflicts, 1);
  assert.deepEqual(await b.read('.vibe/docs/report.pdf'), remote);
  const state = await b.state(), conflict = await getConflict(state, '.vibe/docs/report.pdf');
  assert.equal(conflict?.fileKind, 'asset');
  assert.equal(conflict?.localHash, hashContent(local));
  assert.equal(conflict?.remoteHash, hashContent(remote));
  assert.deepEqual(await readFile(join(state, conflict!.localRecovery!)), local);
  const resolved = await b.mirror.resolveConflict('.vibe/docs/report.pdf', 'keep_local');
  assert.equal(resolved.status, 'resolved');
  assert.equal(await getConflict(state, '.vibe/docs/report.pdf'), null);
  assert.deepEqual(await b.read('.vibe/docs/report.pdf'), local);
  assert.deepEqual(h.assets.get('.vibe/docs/report.pdf')?.bytes, local);
});

test('asset feed merges by path and downloads only the final version', async (t) => {
  const h = await assetFixture(t), b = await h.client('b');
  h.storeAsset('.vibe/docs/report.pdf', Buffer.from([1, 255]), 'application/pdf');
  h.storeAsset('.vibe/docs/report.pdf', Buffer.from([2, 255]), 'application/pdf');
  const result = await b.mirror.syncAssets(undefined, 5000);
  assert.equal(result.ok, true, String(result.lastError));
  assert.deepEqual(await b.read('.vibe/docs/report.pdf'), Buffer.from([2, 255]));
  assert.equal(h.assets.get('.vibe/docs/report.pdf')?.deleted, false);
  assert.equal(h.assetGets(), 1);
});

test('kind switch document to asset deletes the document before uploading the asset', async (t) => {
  const h = await assetFixture(t), a = await h.client('a');
  h.putDoc('.vibe/docs/report.md', 'plain text');
  await a.mirror.sync(true);
  const bytes = Buffer.from([0, 1, 2, 255]);
  await a.write('.vibe/docs/report.md', bytes);
  const result = await a.mirror.syncAssets(undefined, 5000);
  assert.equal(result.ok, true, String(result.lastError));
  assert.equal(h.docs.get('.vibe/docs/report.md')?.content, null);
  assert.deepEqual(h.assets.get('.vibe/docs/report.md')?.bytes, bytes);
});

test('kind switch asset to document deletes the asset before uploading the document', async (t) => {
  const h = await assetFixture(t), a = await h.client('a');
  const bytes = Buffer.from([0, 1, 2, 255]);
  await a.write('.vibe/docs/report.md', bytes);
  await a.mirror.syncAssets(undefined, 5000);
  await a.mirror.syncAssets(undefined, 5000);
  await a.write('.vibe/docs/report.md', 'plain text again');
  const result = await a.mirror.syncAssets(undefined, 5000);
  assert.equal(result.ok, true, String(result.lastError));
  assert.equal(h.assets.get('.vibe/docs/report.md')?.deleted, true);
  assert.equal(h.docs.get('.vibe/docs/report.md')?.content, 'plain text again');
});

test('a remote document delete for a live asset path does not remove the local asset', async (t) => {
  const h = await assetFixture(t), a = await h.client('a');
  const bytes = Buffer.from([0, 1, 2, 255]);
  await a.write('.vibe/docs/report.pdf', bytes);
  await a.mirror.syncAssets(undefined, 5000);
  h.appendDocDelete('.vibe/docs/report.pdf', 1);
  const result = await a.mirror.sync(true);
  assert.equal(result.transportOk, true, String(result.lastError));
  assert.deepEqual(await a.read('.vibe/docs/report.pdf'), bytes);
});

test('quota and unsupported asset endpoints are visible without deleting local files', async (t) => {
  const quota = await assetFixture(t), q = await quota.client('q');
  await q.write('.vibe/docs/report.pdf', Buffer.from([1, 2, 3, 255]));
  quota.rejectAssetPut(413);
  const rejected = await q.mirror.syncAssets(undefined, 5000);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.lastError, 'asset_quota_exceeded');
  assert.deepEqual(await q.read('.vibe/docs/report.pdf'), Buffer.from([1, 2, 3, 255]));

  const unsupported = await assetFixture(t), u = await unsupported.client('u');
  await u.write('.vibe/docs/report.pdf', Buffer.from([4, 5, 6, 255]));
  unsupported.assetFeedStatus(405);
  const skipped = await u.mirror.syncAssets(undefined, 5000);
  assert.equal(skipped.ok, false);
  assert.equal(skipped.lastError, 'asset_unsupported');
  assert.deepEqual(await u.read('.vibe/docs/report.pdf'), Buffer.from([4, 5, 6, 255]));

  const archived = await assetFixture(t), z = await archived.client('z');
  await z.write('.vibe/docs/report.pdf', Buffer.from([7, 8, 255]));
  archived.assetFeedStatus(410);
  const halted = await z.mirror.syncAssets(undefined, 5000);
  assert.equal(halted.ok, false);
  assert.equal(halted.lastError, 'workspace_archived');
  assert.deepEqual(await z.read('.vibe/docs/report.pdf'), Buffer.from([7, 8, 255]));
});

test('restoring an old asset version writes a new version and updates the local copy', async (t) => {
  const h = await assetFixture(t), a = await h.client('a');
  const first = Buffer.from([1, 255]);
  await a.write('.vibe/docs/report.pdf', first);
  await a.mirror.syncAssets(undefined, 5000);
  const second = Buffer.from([2, 255]);
  h.storeAsset('.vibe/docs/report.pdf', second, 'application/pdf');
  await a.mirror.syncAssets(undefined, 5000);
  assert.deepEqual(await a.read('.vibe/docs/report.pdf'), second);
  const restored = await a.mirror.restoreAsset('.vibe/docs/report.pdf', 1);
  assert.equal(restored.version, 3);
  assert.deepEqual(await a.read('.vibe/docs/report.pdf'), first);
  assert.deepEqual(h.assets.get('.vibe/docs/report.pdf')?.bytes, first);
});

test('a failed asset upload after a document delete retries without a second live kind', async (t) => {
  const h = await assetFixture(t), a = await h.client('a');
  h.putDoc('.vibe/docs/report.md', 'plain text');
  await a.mirror.sync(true);
  const bytes = Buffer.from([0, 1, 2, 255]);
  await a.write('.vibe/docs/report.md', bytes);
  h.rejectAssetPut(413);
  const failed = await a.mirror.syncAssets(undefined, 5000);
  assert.equal(failed.ok, false);
  assert.equal(h.docs.get('.vibe/docs/report.md')?.content, null);
  assert.equal(h.assets.has('.vibe/docs/report.md'), false);
  assert.deepEqual(await a.read('.vibe/docs/report.md'), bytes);
  h.rejectAssetPut(null);
  const retried = await a.mirror.syncAssets(undefined, 5000);
  assert.equal(retried.ok, true, String(retried.lastError));
  assert.deepEqual(h.assets.get('.vibe/docs/report.md')?.bytes, bytes);
  assert.equal(h.docs.get('.vibe/docs/report.md')?.content, null);
});

test('local deletion with a remote change resolves by deleting the remote asset', async (t) => {
  const h = await assetFixture(t), a = await h.client('a'), b = await h.client('b');
  await a.write('.vibe/docs/report.pdf', Buffer.from([1, 255]));
  await a.mirror.syncAssets(undefined, 5000);
  await b.mirror.syncAssets(undefined, 5000);
  h.storeAsset('.vibe/docs/report.pdf', Buffer.from([2, 255]), 'application/pdf');
  await rm(join(b.root, '.vibe', 'docs', 'report.pdf'));
  const conflicted = await b.mirror.syncAssets(undefined, 5000);
  assert.equal(conflicted.conflicts, 1);
  const state = await b.state(), conflict = await getConflict(state, '.vibe/docs/report.pdf');
  assert.equal(conflict?.kind, 'local_deleted_remote_modified');
  const resolved = await b.mirror.resolveConflict('.vibe/docs/report.pdf', 'keep_local');
  assert.equal(resolved.status, 'resolved');
  assert.equal(h.assets.get('.vibe/docs/report.pdf')?.deleted, true);
  await assert.rejects(() => b.read('.vibe/docs/report.pdf'), /ENOENT/);
});

test('remote deletion with local changes revives the asset from recovery', async (t) => {
  const h = await assetFixture(t), a = await h.client('a'), b = await h.client('b');
  await a.write('.vibe/docs/report.pdf', Buffer.from([1, 255]));
  await a.mirror.syncAssets(undefined, 5000);
  await b.mirror.syncAssets(undefined, 5000);
  const local = Buffer.from([3, 4, 255]);
  await b.write('.vibe/docs/report.pdf', local);
  h.deleteServerAsset('.vibe/docs/report.pdf');
  const conflicted = await b.mirror.syncAssets(undefined, 5000);
  assert.equal(conflicted.conflicts, 1);
  const state = await b.state(), conflict = await getConflict(state, '.vibe/docs/report.pdf');
  assert.equal(conflict?.kind, 'remote_deleted_local_modified');
  assert.deepEqual(await readFile(join(state, conflict!.localRecovery!)), local);
  const resolved = await b.mirror.resolveConflict('.vibe/docs/report.pdf', 'keep_local');
  assert.equal(resolved.status, 'resolved');
  assert.deepEqual(await b.read('.vibe/docs/report.pdf'), local);
  assert.deepEqual(h.assets.get('.vibe/docs/report.pdf')?.bytes, local);
});

test('a remote document upsert replaces a live asset and clears its asset baseline', async (t) => {
  const h = await assetFixture(t), a = await h.client('a');
  await a.write('.vibe/docs/report.pdf', Buffer.from([1, 2, 255]));
  await a.mirror.syncAssets(undefined, 5000);
  h.deleteServerAsset('.vibe/docs/report.pdf');
  h.putDoc('.vibe/docs/report.pdf', 'document text');
  const result = await a.mirror.sync(true);
  assert.equal(result.transportOk, true, String(result.lastError));
  assert.equal((await a.read('.vibe/docs/report.pdf')).toString(), 'document text');
  assert.equal(h.assets.get('.vibe/docs/report.pdf')?.deleted, true);
  const afterAssets = await a.mirror.syncAssets(undefined, 5000);
  assert.equal(afterAssets.ok, true, String(afterAssets.lastError));
  assert.equal((await a.read('.vibe/docs/report.pdf')).toString(), 'document text');
});

test('a local document switch is not overwritten by an unconsumed asset feed entry', async (t) => {
  const h = await assetFixture(t), a = await h.client('a');
  await a.write('.vibe/docs/report.md', Buffer.from([0, 1, 255]));
  await a.mirror.syncAssets(undefined, 5000);
  await a.write('.vibe/docs/report.md', 'local document text');
  const result = await a.mirror.syncAssets(undefined, 5000);
  assert.equal(result.ok, true, String(result.lastError));
  assert.equal(result.conflicts, 0);
  assert.equal((await a.read('.vibe/docs/report.md')).toString(), 'local document text');
  assert.equal(h.docs.get('.vibe/docs/report.md')?.content, 'local document text');
  assert.equal(h.assets.get('.vibe/docs/report.md')?.deleted, true);
});

test('a stale document feed entry does not overwrite a current local asset', async (t) => {
  const h = await assetFixture(t), a = await h.client('a');
  h.putDoc('.vibe/docs/report.bin', 'old document bytes');
  h.putDoc('.vibe/docs/report.bin', null);
  const bytes = Buffer.from([1, 2, 255]);
  await a.write('.vibe/docs/report.bin', bytes);
  await a.mirror.syncAssets(undefined, 5000);
  const result = await a.mirror.sync(true);
  assert.equal(result.transportOk, true, String(result.lastError));
  assert.deepEqual(await a.read('.vibe/docs/report.bin'), bytes);
});
