import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertNoSyncPathCollisions, scanSyncFiles } from '../runtime/workbench/scan.ts';
import { PROJECT_SKILL_ROOT, validateSyncPath } from '../shared/team-contracts/layout.ts';

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(join(tmpdir(), 'scan-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const put = async (root: string, rel: string, data: string | Uint8Array) => {
  const full = join(root, ...rel.split('/'));
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, data);
};
const sparse = async (root: string, rel: string, size: number) => {
  const full = join(root, ...rel.split('/'));
  await mkdir(join(full, '..'), { recursive: true });
  await writeFile(full, '');
  await truncate(full, size);
};

test('scope is AGENTS.md plus all files under .vibe/ or .agents/skills/, any depth, sorted', async (t) => {
  const root = await fixture(t);
  await put(root, 'AGENTS.md', 'rules');
  await put(root, '.vibe/progress.md', 'p');
  await put(root, '.vibe/lessons/a/b.md', 'l');
  await put(root, '.vibe/tasks/.gitkeep', '');
  await put(root, '.agents/skills/demo/SKILL.md', 'skill');
  await put(root, '.agents/skills/demo/references/a.md', 'reference');
  await put(root, '.agents/other/not-synced.md', 'not synced');
  await put(root, '.legacy/skill/demo/SKILL.md', 'ignored path');
  await put(root, 'src/app.ts', 'not synced');
  await put(root, 'README.md', 'not synced');
  const result = await scanSyncFiles(root);
  assert.deepEqual(result.documents, ['.agents/skills/demo/SKILL.md', '.agents/skills/demo/references/a.md', '.vibe/lessons/a/b.md', '.vibe/progress.md', '.vibe/tasks/.gitkeep', 'AGENTS.md']);
  assert.deepEqual(result.assets, []);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.files, result.documents);
  assert.ok(!Object.keys(result).includes('files'));
});

test('shared contract exposes .agents/skills and rejects host-private or unsupported Skill roots', () => {
  assert.equal(PROJECT_SKILL_ROOT, '.agents/skills');
  for (const path of ['AGENTS.md', '.vibe/progress.md', '.agents/skills/demo/SKILL.md', '.agents/skills/demo/references/a.md']) {
    assert.equal(validateSyncPath(path).ok, true, path);
  }
  for (const path of ['.legacy/skill/demo/SKILL.md', '.claude/skills/demo/SKILL.md', 'skills/demo/SKILL.md', '.agents/skills', '.vibe/.sync/manifest.json']) {
    assert.equal(validateSyncPath(path).ok, false, path);
  }
});

test('device-private .vibe/.sync and temp files are excluded silently', async (t) => {
  const root = await fixture(t);
  await put(root, '.vibe/.sync/manifest.json', '{}');
  await put(root, '.vibe/docs/.tmp-123', 'x');
  await put(root, '.vibe/docs/a.md', 'a');
  const result = await scanSyncFiles(root);
  assert.deepEqual(result.documents, ['.vibe/docs/a.md']);
  assert.deepEqual(result.assets, []);
  assert.deepEqual(result.warnings, []);
});

test('oversized and non-UTF-8 documents become assets; unsupported outside files still warn', async (t) => {
  const root = await fixture(t);
  await put(root, '.vibe/docs/ok.md', 'ok');
  await put(root, '.vibe/docs/edge.md', Buffer.alloc(1024 * 1024, 97));
  await put(root, '.vibe/docs/big.md', Buffer.alloc(1024 * 1024 + 1, 97));
  await put(root, '.vibe/docs/bin.dat', Uint8Array.from([0xff, 0xfe, 0x00, 0x80]));
  await put(root, '.vibe/docs/opaque.bin', Buffer.alloc(1024 * 1024 + 1, 0xff));
  await put(root, '.vibe/lessons/huge.md', Buffer.alloc(1024 * 1024 + 1, 97));
  await put(root, '.vibe/lessons/bin.dat', Uint8Array.from([0xff, 0xfe]));
  const result = await scanSyncFiles(root);
  assert.deepEqual(result.documents, ['.vibe/docs/edge.md', '.vibe/docs/ok.md']);
  assert.deepEqual(result.assets, [
    { path: '.vibe/docs/big.md', size: 1024 * 1024 + 1 },
    { path: '.vibe/docs/bin.dat', size: 4 },
    { path: '.vibe/docs/opaque.bin', size: 1024 * 1024 + 1 },
  ]);
  assert.equal(result.warnings.length, 2);
  assert.ok(result.warnings.some((w) => w.includes('lessons/huge.md') && w.includes('1 MiB')));
  assert.ok(result.warnings.some((w) => w.includes('lessons/bin.dat') && w.includes('UTF-8')));
});

test('exactly 50 MB is an asset and one byte over is skipped with a warning', async (t) => {
  const root = await fixture(t);
  await sparse(root, '.vibe/docs/exact.pdf', 50_000_000);
  await sparse(root, '.vibe/docs/over.pdf', 50_000_001);
  const result = await scanSyncFiles(root);
  assert.deepEqual(result.documents, []);
  assert.deepEqual(result.assets, [{ path: '.vibe/docs/exact.pdf', size: 50_000_000 }]);
  assert.equal(result.warnings.length, 1);
  assert.ok(result.warnings[0].includes('over.pdf') && result.warnings[0].includes('50 MB'));
});

test('a project with no .vibe and no AGENTS.md scans to an empty result', async (t) => {
  const root = await fixture(t);
  assert.deepEqual(await scanSyncFiles(root), { documents: [], assets: [], warnings: [] });
});

test('refinement: .vibe symlink never traversed', { skip: process.platform === 'win32' }, async (t) => {
  const root = await fixture(t), outside = await fixture(t);
  await put(outside, 'secret.md', 'private');
  const { symlink } = await import('node:fs/promises');
  await symlink(outside, join(root, '.vibe'), 'dir');
  const scan = await scanSyncFiles(root);
  assert.deepEqual(scan.documents, []);
  assert.deepEqual(scan.assets, []);
  assert.equal(scan.warnings.length, 1);
});

test('case or prefix collisions across document and asset candidates abort the round', () => {
  assert.throws(() => assertNoSyncPathCollisions(['.vibe/docs/Report.pdf', '.vibe/docs/report.pdf']), /case collision/);
  assert.throws(() => assertNoSyncPathCollisions(['.vibe/docs/a', '.vibe/docs/a/b']), /case collision/);
  assert.doesNotThrow(() => assertNoSyncPathCollisions(['.vibe/docs/a.pdf', '.vibe/docs/b.pdf']));
});
