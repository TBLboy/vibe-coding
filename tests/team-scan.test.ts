import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanSyncFiles } from '../runtime/workbench/scan.ts';
import { scanSyncFiles as scanSyncFilesFromOpenCode } from '../runtime/opencode/plugins/vibe-v2/team/scan.ts';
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

test('scope is AGENTS.md plus all files under .vibe/ or .agents/skills/, any depth, sorted', async (t) => {
  const root = await fixture(t);
  await put(root, 'AGENTS.md', 'rules');
  await put(root, '.vibe/progress.md', 'p');
  await put(root, '.vibe/lessons/a/b.md', 'l');
  await put(root, '.vibe/tasks/.gitkeep', '');
  await put(root, '.agents/skills/demo/SKILL.md', 'skill');
  await put(root, '.agents/skills/demo/references/a.md', 'reference');
  await put(root, '.agents/other/not-synced.md', 'not synced');
  await put(root, '.opencode/skill/demo/SKILL.md', 'legacy path');
  await put(root, '.opencode/memory/project.md', 'not synced');
  await put(root, '.opencode/opencode.json', '{}');
  await put(root, 'src/app.ts', 'not synced');
  await put(root, 'README.md', 'not synced');
  const result = await scanSyncFiles(root);
  assert.deepEqual(result.files, ['.agents/skills/demo/SKILL.md', '.agents/skills/demo/references/a.md', '.vibe/lessons/a/b.md', '.vibe/progress.md', '.vibe/tasks/.gitkeep', 'AGENTS.md']);
  assert.deepEqual(result.warnings, []);
});

test('shared contract exposes .agents/skills and rejects legacy or host-specific Skill roots', () => {
  assert.equal(PROJECT_SKILL_ROOT, '.agents/skills');
  for (const path of ['AGENTS.md', '.vibe/progress.md', '.agents/skills/demo/SKILL.md', '.agents/skills/demo/references/a.md']) {
    assert.equal(validateSyncPath(path).ok, true, path);
  }
  for (const path of ['.opencode/skill/demo/SKILL.md', '.opencode/skills/demo/SKILL.md', '.codex/skills/demo/SKILL.md', '.agents/skills', '.vibe/.sync/manifest.json']) {
    assert.equal(validateSyncPath(path).ok, false, path);
  }
});

test('Codex and OpenCode scanner entrypoints sync the same .agents/skills files', async (t) => {
  const root = await fixture(t);
  await put(root, 'AGENTS.md', 'rules');
  await put(root, '.vibe/progress.md', 'progress');
  await put(root, '.agents/skills/demo/SKILL.md', 'skill');
  await put(root, '.opencode/skill/demo/SKILL.md', 'legacy path');
  const shared = await scanSyncFiles(root);
  const openCode = await scanSyncFilesFromOpenCode(root);
  assert.deepEqual(shared, openCode);
  assert.deepEqual(shared.files, ['.agents/skills/demo/SKILL.md', '.vibe/progress.md', 'AGENTS.md']);
  assert.ok(!shared.files.some(path => path.startsWith('.opencode/')));
});

test('device-private .vibe/.sync and temp files are excluded silently', async (t) => {
  const root = await fixture(t);
  await put(root, '.vibe/.sync/manifest.json', '{}');
  await put(root, '.vibe/docs/.tmp-123', 'x');
  await put(root, '.vibe/docs/a.md', 'a');
  const result = await scanSyncFiles(root);
  assert.deepEqual(result.files, ['.vibe/docs/a.md']);
  assert.deepEqual(result.warnings, []);
});

test('oversized and non-UTF-8 files are skipped with a warning without aborting the round', async (t) => {
  const root = await fixture(t);
  await put(root, '.vibe/docs/ok.md', 'ok');
  await put(root, '.vibe/docs/big.md', Buffer.alloc(1024 * 1024 + 1, 97));
  await put(root, '.vibe/docs/edge.md', Buffer.alloc(1024 * 1024, 97));
  await put(root, '.vibe/docs/bin.dat', Uint8Array.from([0xff, 0xfe, 0x00, 0x80]));
  const result = await scanSyncFiles(root);
  assert.deepEqual(result.files, ['.vibe/docs/edge.md', '.vibe/docs/ok.md']);
  assert.equal(result.warnings.length, 2);
  assert.ok(result.warnings.some((w) => w.includes('big.md') && w.includes('1 MiB')));
  assert.ok(result.warnings.some((w) => w.includes('bin.dat') && w.includes('UTF-8')));
});

test('a project with no .vibe and no AGENTS.md scans to an empty result', async (t) => {
  const root = await fixture(t);
  assert.deepEqual(await scanSyncFiles(root), { files: [], warnings: [] });
});


test('refinement: .vibe symlink never traversed', {skip:process.platform==='win32'},async t=>{
 const root=await fixture(t),outside=await fixture(t);await put(outside,'secret.md','private');
 const {symlink}=await import('node:fs/promises');await symlink(outside,join(root,'.vibe'),'dir');const scan=await scanSyncFiles(root);assert.deepEqual(scan.files,[]);assert.equal(scan.warnings.length,1);
});
