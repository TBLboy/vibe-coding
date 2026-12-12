import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashContent } from '../shared/team-contracts/manifest.ts';
import { assetRecoveryFile, clearConflict, getConflict, listConflicts, recordAssetConflict, recordConflict, resolveAssetConflict } from '../runtime/workbench/conflicts.ts';

async function state(t: { after(fn: () => Promise<void>): void }) {
  const dir = await mkdtemp(join(tmpdir(), 'conf-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const base = { path: '.vibe/progress.md', kind: 'both_modified' as const, local: 'L1', remote: 'R1', baseVersion: 1, remoteVersion: 2 };

test('empty store lists nothing and reads null', async (t) => {
  const dir = await state(t);
  assert.deepEqual(await listConflicts(dir), []);
  assert.equal(await getConflict(dir, base.path), null);
});

test('record then list returns local and cloud content', async (t) => {
  const dir = await state(t);
  const saved = await recordConflict(dir, base, new Date('2026-11-27T00:00:00Z'));
  assert.equal(saved.createdAt, '2026-11-27T00:00:00.000Z');
  const all = await listConflicts(dir);
  assert.equal(all.length, 1);
  assert.equal(all[0].local, 'L1');
  assert.equal(all[0].remote, 'R1');
});

test('a repeated conflict keeps the earliest local content and refreshes only the cloud side', async (t) => {
  const dir = await state(t);
  await recordConflict(dir, base, new Date('2026-11-27T00:00:00Z'));
  const again = await recordConflict(dir, { ...base, local: 'L2', remote: 'R3', remoteVersion: 3 }, new Date('2026-11-28T00:00:00Z'));
  assert.equal(again.local, 'L1');
  assert.equal(again.remote, 'R3');
  assert.equal(again.remoteVersion, 3);
  assert.equal(again.createdAt, '2026-11-27T00:00:00.000Z');
  assert.equal((await listConflicts(dir)).length, 1);
  const recoveryDir=join(dir,'recoveries');
  const saved=await readdir(recoveryDir);assert.equal(saved.length,1);
  assert.equal(JSON.parse(await readFile(join(recoveryDir,saved[0]),'utf8')).local,'L2');
  await recordConflict(dir,{...base,local:'L2'});assert.equal((await readdir(recoveryDir)).length,1);
});

test('deletion conflicts keep null sides; clear removes only that path and leaves no temp files', async (t) => {
  const dir = await state(t);
  await recordConflict(dir, { ...base, kind: 'remote_deleted_local_modified', remote: null });
  await recordConflict(dir, { ...base, path: '.vibe/docs/a.md', kind: 'local_deleted_remote_modified', local: null });
  assert.equal((await getConflict(dir, base.path))?.remote, null);
  await clearConflict(dir, base.path);
  const left = await listConflicts(dir);
  assert.deepEqual(left.map((c) => c.path), ['.vibe/docs/a.md']);
  assert.equal((await readdir(join(dir, 'conflicts'))).some((n) => n.startsWith('.tmp-')), false);
});

test('asset conflicts store content-addressed binary recovery and keep the earliest local bytes', async (t) => {
  const dir = await state(t), local = join(dir, 'local.bin'), first = Buffer.from([0, 1, 2, 255]);
  await writeFile(local, first);
  const remoteHash = hashContent('remote');
  const saved = await recordAssetConflict(dir, {
    path: '.vibe/docs/report.pdf', kind: 'both_modified', localFile: local, localHash: hashContent(first), localSize: first.length,
    remoteHash, remoteSize: 6, baseVersion: 1, remoteVersion: 2,
  }, new Date('2026-11-27T00:00:00Z'));
  assert.equal(saved.fileKind, 'asset');
  assert.equal(saved.local, null);
  assert.equal(saved.remote, null);
  assert.equal(saved.localRecovery, `recoveries/assets/${hashContent(first)}`);
  assert.deepEqual(await readFile(assetRecoveryFile(dir, saved)!), first);
  const second = Buffer.from([9, 9]);
  await writeFile(local, second);
  const again = await recordAssetConflict(dir, {
    path: '.vibe/docs/report.pdf', kind: 'both_modified', localFile: local, localHash: hashContent(second), localSize: second.length,
    remoteHash: hashContent('newer'), remoteSize: 5, baseVersion: 1, remoteVersion: 3,
  });
  assert.equal(again.localRecovery, saved.localRecovery);
  assert.equal(again.localHash, hashContent(first));
  assert.equal(again.localSize, first.length);
  assert.equal(again.remoteVersion, 3);
  assert.equal((await readdir(join(dir, 'recoveries', 'assets'))).length, 1);
});

test('asset conflict resolutions are limited by conflict kind', () => {
  const asset = { path: '.vibe/docs/report.pdf', fileKind: 'asset' as const, local: null, remote: null, baseVersion: 1, remoteVersion: 2, createdAt: '' };
  assert.equal(resolveAssetConflict({ ...asset, kind: 'both_modified' }, 'keep_remote'), 'download_asset');
  assert.equal(resolveAssetConflict({ ...asset, kind: 'both_modified' }, 'keep_local'), 'upload_recovery');
  assert.equal(resolveAssetConflict({ ...asset, kind: 'remote_deleted_local_modified' }, 'keep_local'), 'upload_recovery');
  assert.equal(resolveAssetConflict({ ...asset, kind: 'remote_deleted_local_modified' }, 'accept_delete'), 'delete_local');
  assert.equal(resolveAssetConflict({ ...asset, kind: 'local_deleted_remote_modified' }, 'keep_remote'), 'download_asset');
  assert.equal(resolveAssetConflict({ ...asset, kind: 'local_deleted_remote_modified' }, 'keep_local'), 'delete_remote');
  for (const resolution of ['merged', 'keep_modified', 'accept_delete']) {
    assert.throws(() => resolveAssetConflict({ ...asset, kind: 'both_modified' }, resolution), /invalid_resolution/);
  }
  assert.throws(() => resolveAssetConflict({ ...asset, kind: 'remote_deleted_local_modified', fileKind: 'document' }, 'keep_local'), /invalid_resolution/);
});
