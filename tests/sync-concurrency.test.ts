import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openTeamDatabase } from '../server/store/sqlite.ts';
import { createTeamServer } from '../server/http/router.ts';
import { issueWorkspaceKey } from '../server/domain/key.ts';
import { getChanges } from '../server/domain/changes.ts';
import { getDocument } from '../server/domain/documents.ts';

const ADMIN = 'a'.repeat(40);
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'wb-sync-'));
  const store = openTeamDatabase(join(dir, 'test.sqlite'));
  store.db.exec("INSERT INTO org_node (id,parent_id,name,created_at,updated_at) VALUES ('seed',NULL,'Seed','2026-11-27T00:00:00.000Z','2026-11-27T00:00:00.000Z')");
  const server = createTeamServer(store, { adminToken: ADMIN });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); store.close(); await rm(dir, {recursive:true,force:true}); });
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  async function call(path: string, key: string, method = 'GET', body?: unknown, headers: Record<string,string> = {}) {
    const r = await fetch(base + path, {method, headers:{authorization:'Bearer '+key,...(body===undefined?{}:{'content-type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:r.status, body:await r.json() as any};
  }
  async function create(name: string) {
    const r = await call('/api/workspaces', ADMIN, 'POST', {name,orgNodeId:'seed'});
    assert.equal(r.status,201);
    return {id:r.body.workspace.id as string,key:r.body.key as string};
  }
  return {store,server:server as Server,base,call,create};
}

// Hold the request body open after the server has received headers. Its handler
// has run synchronously up to readBody before this promise resumes. No sleeps.
async function heldRequest(server: Server, base: string, path: string, key: string, method: string, body: unknown, headers: Record<string,string> = {}) {
  const observed = new Promise<void>(r => server.once('request', () => r()));
  const payload = JSON.stringify(body);
  let finish!: () => void;
  const result = new Promise<{status:number,body:any}>((resolve,reject) => {
    const req = request(base+path,{method,headers:{authorization:'Bearer '+key,'content-type':'application/json','content-length':Buffer.byteLength(payload),...headers}},res=>{
      const chunks:Buffer[]=[];res.on('data',c=>chunks.push(c));res.on('end',()=>{try{resolve({status:res.statusCode!,body:JSON.parse(Buffer.concat(chunks).toString())});}catch(e){reject(e);}});res.on('error',reject);
    });
    req.on('error',reject); req.setTimeout(5000,()=>req.destroy(new Error('held request timeout')));
    req.flushHeaders(); finish=()=>req.end(payload);
  });
  await observed;
  return {finish,result};
}

test('archiving during a document upload prevents a late write and leaves the cursor intact', async t => {
  const h=await fixture(t), w=await h.create('Archived');
  const prefix='/api/workspaces/'+w.id, path='.vibe/docs/late.md';
  const before=getChanges(h.store,{workspaceId:w.id,since:0}).nextSeq;
  const held=await heldRequest(h.server,h.base,prefix+'/documents/'+path,w.key,'PUT',{content:'late upload'},{'if-match':'0','idempotency-key':'late-upload'});
  try { assert.equal((await h.call(prefix+'?confirm=archive_workspace',ADMIN,'DELETE')).status,200); } finally { held.finish(); }
  const reply=await held.result;
  assert.equal(reply.status,410);assert.equal(reply.body.error.code,'workspace_archived');
  assert.equal(getDocument(h.store,{workspaceId:w.id,path}),null);
  assert.equal(getChanges(h.store,{workspaceId:w.id,since:0}).nextSeq,before);
  assert.equal((h.store.db.prepare('SELECT count(*) AS n FROM idempotency WHERE workspace_id=?').get(w.id) as {n:number}).n,0);
});

test('replacing a workspace Key during a document delete rejects the old Key', async t=>{
  const h=await fixture(t),w=await h.create('Rotated');
  const prefix='/api/workspaces/'+w.id,path='.vibe/docs/keep.md',url=prefix+'/documents/'+path;
  assert.equal((await h.call(url,w.key,'PUT',{content:'keep'},{'if-match':'0'})).status,200);
  const before=getChanges(h.store,{workspaceId:w.id,since:0}).nextSeq;
  const held=await heldRequest(h.server,h.base,url,w.key,'DELETE',{}, {'if-match':'1'});
  let newKey:string;try{newKey=issueWorkspaceKey(h.store,w.id,Date.now());}finally{held.finish();}
  assert.equal((await held.result).status,401);
  assert.equal((await h.call(url,newKey!)).body.content,'keep');
  assert.equal(getChanges(h.store,{workspaceId:w.id,since:0}).nextSeq,before);
});

test('connect revalidates the workspace after receiving the body',async t=>{
  const h=await fixture(t),w=await h.create('Connect');
  const held=await heldRequest(h.server,h.base,'/api/connect',w.key,'POST',{});
  try{assert.equal((await h.call('/api/workspaces/'+w.id+'?confirm=archive_workspace',ADMIN,'DELETE')).status,200);}finally{held.finish();}
  assert.equal((await held.result).status,410);
});

test('two authorized clients share one workspace with version conflicts, gapless pagination and isolated credentials',async t=>{
  const h=await fixture(t),w=await h.create('Shared'),other=await h.create('Other');
  const prefix='/api/workspaces/'+w.id,path=prefix+'/documents/.vibe/docs/shared.md';
  const a=await h.call('/api/connect',w.key,'POST'),b=await h.call('/api/connect',w.key,'POST');
  assert.equal(a.body.workspace.id,w.id);assert.equal(b.body.workspace.id,w.id);
  const head=getChanges(h.store,{workspaceId:w.id,since:0}).nextSeq;
  const writes=await Promise.all(['A','B'].map(content=>h.call(path,w.key,'PUT',{content},{'if-match':'0'})));
  assert.deepEqual(writes.map(r=>r.status).sort(),[200,409]);
  const winner=await h.call(path,w.key);assert.equal(winner.body.version,1);
  assert.equal(writes.find(r=>r.status===409)!.body.error.details.currentVersion,1);
  assert.equal((await h.call(path,w.key,'PUT',{content:'resolved'},{'if-match':'1'})).status,200);
  assert.equal((await h.call(path,w.key,'DELETE',undefined,{'if-match':'2'})).status,200);
  assert.equal((await h.call(path,w.key,'PUT',{content:'restored'},{'if-match':'3'})).status,200);
  let since=head;const all:any[]=[];
  for(let i=0;i<5;i++){const r=await h.call(prefix+'/changes?since='+since+'&limit=1',w.key);assert.equal(r.status,200);all.push(...r.body.changes);since=r.body.nextSeq;if(!r.body.hasMore)break;}
  assert.deepEqual(all.map(c=>c.seq),[head+1,head+2,head+3,head+4]);
  assert.deepEqual(all.map(c=>c.version),[1,2,3,4]);assert.deepEqual(all.map(c=>c.op),['upsert','upsert','delete','upsert']);
  assert.equal(all.at(-1).content,'restored');
  assert.equal((await h.call(prefix+'/changes?since=0',other.key)).status,403);
  assert.equal((await h.call(path,other.key,'PUT',{content:'wrong'},{'if-match':'4'})).status,403);
  assert.equal((await h.call(prefix+'/documents/.agents/skills/test/SKILL.md',w.key,'PUT',{content:'skill'},{'if-match':'0'})).status,200);
  assert.equal((await h.call(prefix+'/documents/.opencode/skill/test/SKILL.md',w.key,'PUT',{content:'legacy'},{'if-match':'0'})).status,422);
});

test('all body-reading workspace knowledge routes revalidate authorization before processing',async t=>{
  const h=await fixture(t),w=await h.create('Knowledge');const prefix='/api/workspaces/'+w.id;
  for(const suffix of ['/knowledge/check','/knowledge/import','/sources/placeholder/update']){
    const current=issueWorkspaceKey(h.store,w.id,Date.now());
    const held=await heldRequest(h.server,h.base,prefix+suffix,current,'POST',{});
    try{issueWorkspaceKey(h.store,w.id,Date.now());}finally{held.finish();}
    assert.equal((await held.result).status,401,suffix);
  }
});
