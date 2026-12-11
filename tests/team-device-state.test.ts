import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearDeviceBinding, loadDeviceBinding, loadKey, saveDeviceBinding, saveKey, stateDir, stateHome, validateDeviceBinding } from '../runtime/workbench/device-state.ts';

const KEY = 'A'.repeat(32);
const B = { workspaceId: 'ws_1', workspaceType: 'engineering-dev', serverUrl: 'https://wb.example.test:7410/' };
const rootHash = (root: string) => createHash('sha256').update(root).digest('hex').slice(0, 16);

test('state home is the explicit override, else <config dir>/vibe-worklog, else the default host config dir', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'state-home-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const override = join(base, 'device-state');
  assert.equal(stateHome({ VIBE_STATE_HOME: override }), override);
  assert.equal(stateHome({ VIBE_STATE_HOME: `  ${override}  ` }), override, 'the override is trimmed');
  assert.equal(stateHome({ VIBE_STATE_HOME: '', CLAUDE_CONFIG_DIR: join(base, 'cfg') }), join(base, 'cfg', 'vibe-worklog'));
  assert.equal(stateHome({ CLAUDE_CONFIG_DIR: join(base, 'cfg') }), join(base, 'cfg', 'vibe-worklog'));
  assert.equal(stateHome({}), join(homedir(), '.claude', 'vibe-worklog'));
});

test('the state home is canonicalized once, so a symbolic link never reaches a state file', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'state-canonical-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const real = join(base, 'real');
  await mkdir(real);
  try { await symlink(real, join(base, 'link'), 'dir'); }
  catch (error) {
    if (process.platform !== 'win32' && (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    return t.skip(`symbolic links are unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
  assert.equal(stateHome({ VIBE_STATE_HOME: join(base, 'link', 'nested') }), join(real, 'nested'), 'the existing part is resolved and the missing tail is kept');
});

test('state dir is outside the project, under projects/, and keyed by the first 16 hex digits of the root hash', () => {
  const env = { VIBE_STATE_HOME: join(tmpdir(), 'device-state') };
  const a = stateDir('/work/a', env), b = stateDir('/work/b', env);
  assert.notEqual(a, b);
  assert.equal(a, join(tmpdir(), 'device-state', 'projects', rootHash('/work/a')));
  assert.equal(stateDir('/work/a', env), a);
  assert.match(a.slice(-16), /^[0-9a-f]{16}$/u);
});

test('the removed legacy-state override is ignored: nothing is read from or copied into the state dir', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'state-legacy-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const old = join(base, 'old-state');
  const root = join(base, 'project');
  await mkdir(old, { recursive: true });
  await mkdir(root, { recursive: true });
  await writeFile(join(old, 'binding.json'), 'old-binding');
  await writeFile(join(old, 'manifest.json'), 'old-manifest');
  const env = { VIBE_STATE_HOME: join(base, 'home'), VIBE_WORKBENCH_LEGACY_STATE_DIR: old };
  const dest = stateDir(root, env);
  assert.equal(dest, join(base, 'home', 'projects', rootHash(root)), 'the override does not move the state dir');
  await saveDeviceBinding(dest, B);
  assert.deepEqual((await readdir(dest)).sort(), ['binding.json']);
  assert.deepEqual(await loadDeviceBinding(dest), { ...B, serverUrl: 'https://wb.example.test:7410' });
  assert.deepEqual((await readdir(old)).sort(), ['binding.json', 'manifest.json'], 'the legacy directory is left untouched');
  assert.equal(await readFile(join(old, 'binding.json'), 'utf8'), 'old-binding');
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
