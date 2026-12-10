import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearDeviceBinding, loadDeviceBinding, loadKey, migrateExplicitLegacyState, saveDeviceBinding, saveKey, stateDir, validateDeviceBinding } from '../runtime/workbench/device-state.ts';

const KEY = 'A'.repeat(32);
const B = { workspaceId: 'ws_1', workspaceType: 'engineering-dev', serverUrl: 'https://wb.example.test:7410/' };

test('state dir is outside the project and derived from the real root', () => {
  const env = { CODEX_HOME: join(tmpdir(), 'cfg') };
  const a = stateDir('/work/a', env), b = stateDir('/work/b', env);
  assert.notEqual(a, b);
  assert.ok(a.startsWith(join(tmpdir(), 'cfg', 'vibe-worklog')));
  assert.equal(stateDir('/work/a', env), a);
});

test('explicit legacy state migration copies only missing entries once', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'state-migrate-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const old = join(base, 'old-state');
  const root = join(base, 'project');
  await mkdir(old, { recursive: true });
  await mkdir(root, { recursive: true });
  await writeFile(join(old, 'binding.json'), 'old-binding');
  await writeFile(join(old, 'manifest.json'), 'old-manifest');
  const env = { CODEX_HOME: join(base, 'home'), VIBE_WORKBENCH_LEGACY_STATE_DIR: old };
  const dest = stateDir(root, env);
  await mkdir(dest, { recursive: true });
  await writeFile(join(dest, 'binding.json'), 'current-binding');
  assert.equal(await migrateExplicitLegacyState(root, env), true);
  assert.equal(await readFile(join(dest, 'binding.json'), 'utf8'), 'current-binding');
  assert.equal(await readFile(join(dest, 'manifest.json'), 'utf8'), 'old-manifest');
  assert.ok((await readdir(dest)).includes('.legacy-migration-complete'));
  assert.equal(await migrateExplicitLegacyState(root, env), false);
});
test('binding round-trips with normalized url; key stays separate and validated', async (t) => {
  const dir = join(await mkdtemp(join(tmpdir(), 'dev-state-')), 's');
  t.after(() => rm(join(dir, '..'), { recursive: true, force: true }));
  assert.equal(await loadDeviceBinding(dir), null);
  await saveDeviceBinding(dir, B);
  assert.deepEqual(await loadDeviceBinding(dir), { ...B, serverUrl: 'https://wb.example.test:7410' });
  await saveKey(dir, KEY);
  assert.equal(await loadKey(dir), KEY);
  assert.deepEqual((await readdir(dir)).sort(), ['binding.json', 'credentials.json']);
  if (process.platform !== 'win32') assert.equal((await stat(join(dir, 'credentials.json'))).mode & 0o077, 0);
  await assert.rejects(() => saveKey(dir, 'short'), /invalid key/);
});

test('invalid bindings are rejected and disconnect keeps other state', async (t) => {
  const dir = join(await mkdtemp(join(tmpdir(), 'dev-state-')), 's');
  t.after(() => rm(join(dir, '..'), { recursive: true, force: true }));
  for (const bad of [null, [], { ...B, workspaceId: '../x' }, { ...B, workspaceType: 'Bad Type' }, { ...B, serverUrl: 'ftp://x' }, { ...B, serverUrl: 'https://u:p@x' }, { ...B, serverUrl: 'https://x/?a=1' }]) {
    assert.throws(() => validateDeviceBinding(bad));
  }
  await saveDeviceBinding(dir, B); await saveKey(dir, KEY);
  await clearDeviceBinding(dir);
  assert.equal(await loadDeviceBinding(dir), null);
  assert.equal(await loadKey(dir), null);
});


test('refinement: bound legacy migration, identities separated, unowned data retained and operation lock exclusive',async t=>{
 const {workspaceStateDir,migrateLegacyState,withStateLock}=await import('../runtime/workbench/device-state.ts');
 const {mkdir,writeFile,readFile}=await import('node:fs/promises');
 const dir=await mkdtemp(join(tmpdir(),'state-refine-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await writeFile(join(dir,'manifest.json'),'old');await migrateLegacyState(dir,B);
 assert.equal(await readFile(join(workspaceStateDir(dir,B),'manifest.json'),'utf8'),'old');
 const other={...B,workspaceId:'ws_2'},sameIdOtherUrl={...B,serverUrl:'https://other.example.test'};
 assert.notEqual(workspaceStateDir(dir,B),workspaceStateDir(dir,other));assert.notEqual(workspaceStateDir(dir,B),workspaceStateDir(dir,sameIdOtherUrl));
 await assert.rejects(readFile(join(workspaceStateDir(dir,other),'manifest.json')));
 await writeFile(join(dir,'manifest.json'),'unknown');await migrateLegacyState(dir,null);
 const backup=(await readdir(dir)).find(x=>x.startsWith('legacy-unowned-'))!;assert.equal(await readFile(join(dir,backup,'manifest.json'),'utf8'),'unknown');
 await withStateLock(dir,async()=>{await assert.rejects(withStateLock(dir,async()=>{}),/sync busy/);});
});


test('shared operation lock recovers after a real process crash and remains exclusive', { timeout: 15000 }, async t => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const { withStateLock } = await import('../runtime/workbench/device-state.ts');
  const { readOwner, releaseOwnerLock } = await import('../runtime/workbench/owner-lock.ts');
  const { writeFile, readFile } = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'operation-crash-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const url = new URL('../runtime/workbench/device-state.ts', import.meta.url).href;
  const script = `import { withStateLock } from ${JSON.stringify(url)}; await withStateLock(process.argv[1], async()=>{console.log('locked');setInterval(()=>{},1000);await new Promise(()=>{});});`;
  const child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script, dir], {stdio:['ignore','pipe','pipe']});
  const exited = once(child, 'exit');
  t.after(() => { if(child.exitCode===null && child.signalCode===null) child.kill('SIGKILL'); });
  await new Promise<void>((resolve,reject)=>{child.stdout.once('data',()=>resolve());child.once('exit',()=>reject(new Error('child exited before acquiring lock')));});
  const old = await readOwner(join(dir,'operation.lock'));
  assert.equal(old?.pid,child.pid);
  await assert.rejects(withStateLock(dir,async()=>{}),/sync busy/);
  child.kill('SIGKILL'); await exited;
  await withStateLock(dir, async()=>{
    const fresh = await readOwner(join(dir,'operation.lock'));
    assert.ok(fresh && fresh.token!==old?.token);
    assert.equal(await releaseOwnerLock(join(dir,'operation.lock'),old!.token),false);
    await assert.rejects(withStateLock(dir,async()=>{}),/sync busy/);
  });
  await writeFile(join(dir,'operation.lock'),JSON.stringify({pid:child.pid,at:0}));
  await withStateLock(dir,async()=>{});
  await writeFile(join(dir,'operation.lock'),'');
  await assert.rejects(withStateLock(dir,async()=>{}),/sync busy/);
  assert.equal(await readFile(join(dir,'operation.lock'),'utf8'),'');
});

test('stale-generation contenders cannot remove a newly acquired owner', async t=>{
  const { acquireOwnerLock, releaseOwnerLock, readOwner }=await import('../runtime/workbench/owner-lock.ts');
  const {mkdir,writeFile}=await import('node:fs/promises');
  const dir=await mkdtemp(join(tmpdir(),'owner-race-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'lock');await mkdir(path);await writeFile(join(path,'dead-owner'),JSON.stringify({pid:99999999,token:'dead-owner',startedAt:0,pidStartedAt:null}));
  const results=await Promise.all(Array.from({length:24},()=>acquireOwnerLock(path)));
  const winners=results.filter(x=>x!==null);
  assert.equal(winners.length,1);
  assert.equal((await readOwner(path))?.token,winners[0]!.token);
  assert.equal(await releaseOwnerLock(path,'dead-owner'),false);
  await releaseOwnerLock(path,winners[0]!.token);
  assert.equal(await readOwner(path),null);
});
