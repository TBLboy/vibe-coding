import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { hashContent } from '../shared/team-contracts/manifest.ts';
import { connectWorkspace } from '../runtime/workbench/binding.ts';
import { TeamMirror } from '../runtime/workbench/mirror.ts';
import { listConflicts } from '../runtime/workbench/conflicts.ts';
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
