import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { hashContent } from '../shared/team-contracts/manifest.ts';
import { connectWorkspace } from '../runtime/opencode/plugins/vibe-v2/team/binding.ts';
import { TeamMirror } from '../runtime/opencode/plugins/vibe-v2/team/mirror.ts';
import { setupTeam } from '../runtime/opencode/plugins/vibe-v2/team/setup-team.ts';
import type { HostContext, ToolDefinition, ToolAfterEvent } from '../runtime/opencode/plugins/vibe-v2/host-contract.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { listConflicts } from '../runtime/opencode/plugins/vibe-v2/team/conflicts.ts';
import { boundStateDir } from '../runtime/opencode/plugins/vibe-v2/team/device-state.ts';
import { setup } from '../runtime/opencode/plugins/vibe-v2/setup.ts';
import { createSessionMemory, replaceSection } from '../runtime/core/session-memory.ts';

const KEY = 'K'.repeat(32);

async function fixture(t: { after(fn: () => Promise<void>): void }, options: { delayMs?: number; pageLimit?: number; failSince?:number } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'mir-'));
  const saved = process.env.OPENCODE_CONFIG_DIR;
  process.env.OPENCODE_CONFIG_DIR = join(base, 'cfg');
  const root = join(base, 'proj');
  await mkdir(root);
  const docs = new Map<string, { version: number; content: string | null }>();
  const changes: any[] = [];
  let archived = false, failedPage=false;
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
        const page=changes.filter(c=>c.seq>since).slice(0,options.pageLimit??200),nextSeq=page.at(-1)?.seq??since;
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
      send(200, { version, hash: content === null ? null : hashContent(content) });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.closeAllConnections(); server.close(); if (saved === undefined) delete process.env.OPENCODE_CONFIG_DIR; else process.env.OPENCODE_CONFIG_DIR = saved; await rm(base, { recursive: true, force: true }); });
  const serverUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  await connectWorkspace(root, { serverUrl, key: KEY });
  const local = async (rel: string) => readFile(join(root, ...rel.split('/')), 'utf8');
  const write = async (rel: string, text: string) => { const f = join(root, ...rel.split('/')); await mkdir(join(f, '..'), { recursive: true }); await writeFile(f, text); };
  return { root, docs, put, local, write, setArchived: (v: boolean) => { archived = v; }, mirror: new TeamMirror(root, { budgetMs: 5000 }) };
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
  assert.equal(r.ok, true, String(r.lastError));
  assert.equal(await h.local('AGENTS.md'), 'cloud');
  const list = await listConflicts(await boundStateDir(await (await import('node:fs/promises')).realpath(h.root)));
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'both_modified');
  assert.equal(list[0].local, 'local');
  assert.equal(r.conflicts, 1);
  assert.deepEqual(await readdir(h.root), ['AGENTS.md']);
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


test('refinement: repeated conflicts and edits before resolution are protected',async t=>{
 const h=await fixture(t);h.put('AGENTS.md','remote0');await h.write('AGENTS.md','localA');assert.equal((await h.mirror.sync(true)).ok,true);
 h.put('AGENTS.md','remote1');await h.write('AGENTS.md','localB');assert.equal((await h.mirror.sync(true)).ok,true);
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
 const h=await fixture(t);h.put('AGENTS.md','r1');await h.write('AGENTS.md','a');assert.equal((await h.mirror.sync(true)).ok,true);const before=h.mirror.status().cursor;
 const dir=await boundStateDir(h.root);await writeFile(join(dir,'recoveries'),'blocked directory');await h.write('AGENTS.md','b');h.put('AGENTS.md','r2');
 const r=await h.mirror.sync(true);assert.equal(r.ok,false);assert.equal(r.cursor,before);assert.equal(await h.local('AGENTS.md'),'b');assert.equal((await listConflicts(dir))[0].local,'a');
});


test('production sync hooks accept future primary Agents without granting workspace administration', async t => {
  const h = await fixture(t);
  const savedInterval = process.env.VIBE_TEAM_SYNC_INTERVAL_MS;
  process.env.VIBE_TEAM_SYNC_INTERVAL_MS = '0'; // isolate hook-triggered sync from the periodic fallback
  const sessions: Record<string, {agent?:string; parentID?:string}> = {
    build: {agent:'vibe-build'}, design: {agent:'vibe-design'}, future: {agent:'future-primary'},
    child: {agent:'vibe-build',parentID:'build'}, reviewer:{agent:'vibe-reviewer',parentID:'build'},
    other:{agent:'vibe-build'}, omitted:{},
  };
  const tools = new Map<string, ToolDefinition>();
  let contextHook!: (event:{sessionID:string;system:{type:'text';text:string}[]})=>Promise<void>;
  let afterHook!: (event:ToolAfterEvent)=>Promise<void>;
  const ctx: HostContext = {
    storage:{get:async()=>undefined,set:async()=>{},remove:async()=>{}},
    command:{transform:async()=>{}},
    tool:{transform:async fn=>fn({add:tool=>{tools.set(tool.name,tool);}}),hook:async(_,fn)=>{afterHook=fn;}},
    session:{get:async({sessionID})=>sessions[sessionID],context:async()=>[],prompt:async()=>{},hook:async(_,fn)=>{contextHook=fn;}},
    permission:{hook:async()=>{}},
  };
  const stop = await setupTeam(ctx,h.root,async id=>id==='other'?null:h.root);
  t.after(()=>{stop(); if(savedInterval===undefined) delete process.env.VIBE_TEAM_SYNC_INTERVAL_MS; else process.env.VIBE_TEAM_SYNC_INTERVAL_MS=savedInterval;});
  const context = async (sessionID:string) => {const e={sessionID,system:[] as {type:'text';text:string}[]}; await contextHook(e); return e.system;};
  const after = (sessionID:string, agent:string) => afterHook({tool:'write',sessionID,agent,messageID:'m',id:'t',input:{},status:'completed'});
  await h.write('.vibe/docs/design.md','design fact');
  assert.equal((await context('design')).length,1);
  assert.equal(h.docs.get('.vibe/docs/design.md')?.content,'design fact');
  for(const id of ['child','reviewer','other','missing']) assert.equal((await context(id)).length,0,id);
  const status=tools.get('workspace_status')!;
  for(const [id,agent] of [['design','vibe-design'],['future','future-primary'],['design','vibe-build'],['child','vibe-build'],['other','vibe-build']]) {
    assert.match((await status.execute({}, {sessionID:id,agent})).content,/Rejected/,id);
  }
  assert.equal(JSON.parse((await status.execute({}, {sessionID:'build',agent:'vibe-build'})).content).bound,true);
  await h.write('.vibe/docs/future.md','future fact');
  await after('child','vibe-build');
  await delay(2200);
  assert.equal(h.docs.has('.vibe/docs/future.md'),false,'child completion does not schedule sync');
  await after('future','future-primary');
  const deadline=Date.now()+6000;
  while(!h.docs.has('.vibe/docs/future.md') && Date.now()<deadline) await delay(100);
  assert.equal(h.docs.get('.vibe/docs/future.md')?.content,'future fact');
});

test('real setup syncs before memory injection and saved memory uses the existing debounce once',async t=>{
 const h=await fixture(t),interval=process.env.VIBE_TEAM_SYNC_INTERVAL_MS;
 process.env.VIBE_TEAM_SYNC_INTERVAL_MS='0';
 await h.write('.vibe/progress.md','fixture');
 const path='.vibe/sessions/main/current-session.md';
 h.put(path,replaceSection(createSessionMemory(),'build','REMOTE_AFTER_SYNC'));
 const tools=new Map<string,ToolDefinition>(),afterHooks:((event:ToolAfterEvent)=>Promise<void>)[]=[];
 let contextHook!:(event:{sessionID:string;system:{type:'text';text:string}[]})=>Promise<void>,contextHooks=0;
 const info={directory:h.root,agent:'vibe-build'};
 const ctx:HostContext={
  location:{directory:h.root},storage:{get:async()=>undefined,set:async()=>{},remove:async()=>{}},command:{transform:async()=>{}},
  tool:{transform:async fn=>fn({add:tool=>{tools.set(tool.name,tool);}}),hook:async(_,fn)=>{afterHooks.push(fn);}},
  session:{get:async()=>info,context:async()=>[],prompt:async()=>{},hook:async(_,fn)=>{contextHook=fn;contextHooks++;}},permission:{assert:async()=>{},hook:async()=>{}},
 };
 const stop=await setup(ctx);t.after(async()=>{stop?.();if(interval===undefined)delete process.env.VIBE_TEAM_SYNC_INTERVAL_MS;else process.env.VIBE_TEAM_SYNC_INTERVAL_MS=interval;});
 assert.equal(contextHooks,1);
 const event={sessionID:'main',system:[] as {type:'text';text:string}[]};await contextHook(event);
 assert.match(event.system[0].text,/REMOTE_AFTER_SYNC/);assert.match(event.system[0].text,/synced at context preparation/);
 const memory=tools.get('vibe_session_memory')!;
 const read=JSON.parse((await memory.execute({action:'read'},{sessionID:'main',agent:'vibe-build'})).content);
 const saved=JSON.parse((await memory.execute({action:'replace',expectedRevision:read.revision,content:'LOCAL_SAVED'},{sessionID:'main',agent:'vibe-build'})).content);
 assert.equal(saved.status,'saved');
 for(const fn of afterHooks)await fn({tool:'vibe_session_memory',sessionID:'main',agent:'vibe-build',messageID:'m',id:'x',input:{},status:'completed',result:{output:saved}});
 await delay(2300);assert.match(h.docs.get(path)!.content!,/LOCAL_SAVED/);assert.equal(h.docs.get(path)!.version,2);
 await contextHook(event);assert.equal(event.system.length,1);assert.match(event.system[0].text,/LOCAL_SAVED/);
 info.agent='vibe-design';await contextHook(event);assert.doesNotMatch(event.system[0].text,/LOCAL_SAVED|Authoritative Session mode/);
 info.agent='vibe-build';h.setArchived(true);await contextHook(event);
 assert.match(event.system[0].text,/LOCAL_SAVED/);assert.match(event.system[0].text,/cloud latest not confirmed/);
});
