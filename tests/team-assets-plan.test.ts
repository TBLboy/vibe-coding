import assert from 'node:assert/strict';
import test from 'node:test';
import { planPull, planPush } from '../runtime/workbench/sync-plan.ts';
import { hashContent } from '../shared/team-contracts/manifest.ts';

const asset = (content: string) => ({ version: 2, hash: hashContent(content) });
const local = hashContent('local'), remote = hashContent('remote');

test('asset planPush covers new, unchanged, modified and missing files', () => {
  assert.deepEqual(planPush(undefined, local), { action: 'push', baseVersion: 0 });
  assert.deepEqual(planPush(asset('local'), local), { action: 'noop' });
  assert.deepEqual(planPush(asset('remote'), local), { action: 'push', baseVersion: 2 });
  assert.deepEqual(planPush(asset('local'), null), { action: 'pushDelete', baseVersion: 2 });
  assert.deepEqual(planPush(undefined, null), { action: 'noop' });
});

test('asset planPull adopts equal content, applies untouched paths and types conflicts', () => {
  assert.deepEqual(planPull(asset('local'), local, local), { action: 'adopt' });
  assert.deepEqual(planPull(undefined, null, remote), { action: 'apply' });
  assert.deepEqual(planPull(asset('old'), hashContent('old'), remote), { action: 'apply' });
  assert.deepEqual(planPull(asset('base'), local, remote), { action: 'conflict', kind: 'both_modified' });
  assert.deepEqual(planPull(asset('base'), null, remote), { action: 'conflict', kind: 'local_deleted_remote_modified' });
  assert.deepEqual(planPull(asset('base'), local, null), { action: 'conflict', kind: 'remote_deleted_local_modified' });
  assert.deepEqual(planPull(undefined, null, null), { action: 'adopt' });
});
