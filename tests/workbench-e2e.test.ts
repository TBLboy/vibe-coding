import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { connectWorkspace } from '../runtime/opencode/plugins/vibe-v2/team/binding.ts';
import { TeamMirror } from '../runtime/opencode/plugins/vibe-v2/team/mirror.ts';
import { listConflicts } from '../runtime/opencode/plugins/vibe-v2/team/conflicts.ts';
import { importWorkspace } from '../runtime/opencode/plugins/vibe-v2/team/import-workspace.ts';
import { TeamClient } from '../runtime/opencode/plugins/vibe-v2/team/client.ts';
import { clearDeviceBinding,stateDir,withStateLock,boundStateDir } from '../runtime/opencode/plugins/vibe-v2/team/device-state.ts';
import { replaceSection } from '../runtime/core/session-memory.ts';

// Real Workbench process (sibling worktree) + two independent plugin clients (V14).
// The sibling directory was renamed to vibe-coding-workbench; accept the current name,
// the historical one, and an explicit override so a rename never breaks the test.
const SERVER = process.env.VIBE_WORKBENCH_SERVER
  ? resolve(process.env.VIBE_WORKBENCH_SERVER)
  : ['vibe-coding-workbench', 'team-workspace-workbench']
      .map(name => resolve(import.meta.dirname, '..', '..', name, 'server', 'main.ts'))
      .find(candidate => existsSync(candidate))
    ?? resolve(import.meta.dirname, '..', '..', 'vibe-coding-workbench', 'server', 'main.ts');
const ADMIN = 'e'.repeat(40);

test('two devices converge through a real Workbench: sync, conflict, delete', { timeout: 150000 }, async (t) => {
  assert.ok(existsSync(SERVER), 'the workbench worktree must sit next to this one: ' + SERVER);
  const base = await mkdtemp(join(tmpdir(), 'wb-e2e-'));
  const savedCfg = process.env.OPENCODE_CONFIG_DIR;
  process.env.OPENCODE_CONFIG_DIR = join(base, 'cfg');
  const child = spawn(process.execPath, ['--experimental-strip-types', SERVER], { env: { ...process.env, TEAM_DB_PATH: join(base, 'w.sqlite'), TEAM_PORT: '0', WORKBENCH_ADMIN_TOKEN: ADMIN }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null) { child.kill(); await exited; }
    if (savedCfg === undefined) delete process.env.OPENCODE_CONFIG_DIR; else process.env.OPENCODE_CONFIG_DIR = savedCfg;
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  let out = '', err = '';
  child.stderr.on('data', (c) => { err += c; });
  const port = await new Promise<number>((res, rej) => {
    child.stdout.on('data', (c) => { out += c; for (const l of out.split('\n')) { try { const e = JSON.parse(l); if (e.event === 'listening') res(e.port); } catch { /* partial line */ } } });
    child.once('exit', (code) => rej(new Error('server exited ' + code + ': ' + err)));
  });
  const serverUrl = 'http://127.0.0.1:' + port;
  const nodeResponse = await fetch(serverUrl + '/api/org/nodes', { method: 'POST', headers: { authorization: 'Bearer ' + ADMIN, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'E2E root' }) });
  assert.equal(nodeResponse.status, 201);
  const { node } = (await nodeResponse.json()) as { node: { id: string } };
  const created = await fetch(serverUrl + '/api/workspaces', { method: 'POST', headers: { authorization: 'Bearer ' + ADMIN, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'E2E', orgNodeId: node.id }) });
  assert.equal(created.status, 201);
  const { key } = (await created.json()) as { key: string };

  const mk = async (name: string) => {
    const root = join(base, name);
    await mkdir(root);
    await connectWorkspace(root, { serverUrl, key });
    const file = (rel: string) => join(root, ...rel.split('/'));
    return {
      root, mirror: new TeamMirror(root, { budgetMs: 20000 }),
      read: (rel: string) => readFile(file(rel), 'utf8'),
      write: async (rel: string, text: string) => { await mkdir(join(file(rel), '..'), { recursive: true }); await writeFile(file(rel), text); },
      remove: (rel: string) => rm(file(rel)),
    };
  };
  // Fresh Codex project (no local template) binds through the bundled CLI,
  // downloads the authoritative remote template, and shares its real binding.
  const fresh=join(base,'fresh-codex');await mkdir(fresh);
  const { dispatchHook } = await import('../runtime/codex/workbench/hooks.ts');
  const { listSessions, processStartToken, processCommand, startDaemon, stopDaemon } = await import('../runtime/codex/workbench/control.ts');
  const { runDaemon } = await import('../runtime/codex/workbench/daemon.ts');
  const { execFileSync } = await import('node:child_process');
  const env={...process.env,VIBE_WORKBENCH_DISABLE_DAEMON:'1'};
  const host={pid:process.pid,startedAt:processStartToken(process.pid),command:processCommand(process.pid),verified:true};
  await dispatchHook({hook_event_name:'SessionStart',session_id:'fresh-codex',cwd:fresh},{host,env,manageDaemon:false});
  assert.equal((await listSessions(await realpath(fresh),env)).length,1);
  assert.equal(existsSync(join(fresh,'.vibe')),false);
  const input=join(base,'fresh-input.json');await writeFile(input,JSON.stringify({workspaceRoot:fresh,serverUrl,key}),{mode:0o600});
  const cli=resolve(import.meta.dirname,'../codex-plugin/scripts/vibe.mjs');
  const bound=JSON.parse(execFileSync(process.execPath,[cli,'workbench','connect','--input',input],{env,encoding:'utf8'}));
  assert.equal(bound.ok,true);assert.equal(bound.sync.ok,true);
  assert.match(await readFile(join(fresh,'AGENTS.md'),'utf8'),/VIBE-PROJECT-GENERAL/);
  assert.ok(existsSync(join(fresh,'.vibe','progress.md')));
  await mkdir(join(fresh,'.vibe','docs'),{recursive:true});
  // Real shared client + daemon loop with injected host permission.
  await writeFile(join(fresh,'.vibe','docs','fresh-auto.md'),'automatic fresh bind\n');
  await runDaemon({root:fresh,env,isPluginEnabled:async()=>true,intervalMs:10,maxTicks:1});
  const observer=await mk('fresh-observer');
  assert.equal((await observer.mirror.sync(true)).ok,true);
  assert.equal(await observer.read('.vibe/docs/fresh-auto.md'),'automatic fresh bind\n');

  // Start the shipped JS daemon with isolated plugin authorization and state.
  // Neither receiver-side sync() calls nor later hooks may deliver these edits.
  const codeHome = join(base, 'codex-home');
  await mkdir(codeHome);
  await writeFile(join(codeHome, 'config.toml'), '[plugins."vibe-coding@fixture"]\nenabled = true\n');
  const daemonEnv = { ...env, VIBE_WORKBENCH_DISABLE_DAEMON: '0', CODEX_HOME: codeHome,
    VIBE_WORKBENCH_CODEX_BIN: join(base, 'unused-cli'), VIBE_WORKBENCH_MARKETPLACE: 'fixture',
    VIBE_WORKBENCH_PLUGIN_ROOT: resolve(import.meta.dirname, '../codex-plugin'), VIBE_WORKBENCH_SYNC_INTERVAL_MS: '1000' };
  const script = resolve(daemonEnv.VIBE_WORKBENCH_PLUGIN_ROOT, 'dist/runtime/codex/workbench/daemon.js');
  assert.equal((await startDaemon(fresh, { env: daemonEnv, daemonPath: script })).started, true);
  try {
    await dispatchHook({ hook_event_name: 'SessionEnd', session_id: 'fresh-codex', cwd: fresh }, { env: daemonEnv });
    assert.deepEqual(await listSessions(fresh, daemonEnv), []);
    await new Promise(resolve => setTimeout(resolve, 32_000));
    await observer.write('.vibe/docs/idle-in.md', 'from peer after last chat\n');
    assert.equal((await observer.mirror.sync(true)).ok, true);
    await writeFile(join(fresh, '.vibe/docs/idle-out.md'), 'from idle Codex\n');
    const deadline = Date.now() + 15_000;
    let inbound: string | undefined, outbound: string | undefined;
    do {
      await new Promise(resolve => setTimeout(resolve, 400));
      inbound = await readFile(join(fresh, '.vibe/docs/idle-in.md'), 'utf8').catch(() => undefined);
      assert.equal((await observer.mirror.sync(true)).ok, true);
      outbound = await observer.read('.vibe/docs/idle-out.md').catch(() => undefined);
    } while ((!inbound || !outbound) && Date.now() < deadline);
    assert.equal(inbound, 'from peer after last chat\n');
    assert.equal(outbound, 'from idle Codex\n');
  } finally {
    assert.equal(await stopDaemon(fresh, { env: daemonEnv, waitForStartMs: 500 }), true);
  }

  const A = await mk('a'), B = await mk('b');

  const a1 = await A.mirror.sync(true);
  assert.equal(a1.ok, true, String(a1.lastError));
  assert.match(await A.read('AGENTS.md'), /VIBE-PROJECT-GENERAL/);
  const b1 = await B.mirror.sync(true);
  assert.equal(b1.ok, true, String(b1.lastError));
  assert.equal(await B.read('AGENTS.md'), await A.read('AGENTS.md'));

  // New remote blank initialization and the local published pack have identical bytes.
  const pack=JSON.parse(await readFile(resolve(import.meta.dirname,'../shared/team-contracts/templates/engineering-dev.json'),'utf8'));
  assert.equal(pack.version,6);
  for(const f of pack.files)assert.equal(await A.read(f.path),f.content);
  // Cross-device knowledge transport, not an assertion about Agent retrieval behavior.
  const memory = {
    '.vibe/lessons/README.md': '# Lessons\n| sync-retry | bug | active | retry, timeout | do not infer success |\n',
    '.vibe/lessons/sync-retry.md': '# Retry\nTrigger: timeout. Cause: unknown. Prevention: check actual state.\n',
    '.vibe/requirements/sync.md': '# Sync\nStatus: active. Verify first sync separately.\n',
    '.vibe/requirements/README.md': '# Requirements\n| sync | Sync | active | 1 | - |\n',
    '.vibe/sessions/ses_a/current-session.md': '# Build Working Memory\nVerify local state; historical result is not current evidence.\n# Design Working Memory\nConfirmed business boundary.\n',
  };
  for(const [path,content] of Object.entries(memory))await A.write(path,content);
  assert.equal((await A.mirror.sync(true)).ok,true);
  assert.equal((await B.mirror.sync(true)).ok,true);
  for(const [path,content] of Object.entries(memory))assert.equal(await B.read(path),content);
  // Different role regions still use the existing whole-file cloud conflict protocol.
  const sessionPath='.vibe/sessions/ses_a/current-session.md';
  const baseline=await A.read(sessionPath);
  const buildEdit=replaceSection(baseline,'build','A build edit');
  const designEdit=replaceSection(baseline,'design','B design edit');
  await A.write(sessionPath,buildEdit);await B.write(sessionPath,designEdit);
  assert.equal((await A.mirror.sync(true)).ok,true);
  assert.equal((await B.mirror.sync(true)).conflicts,1);
  assert.equal(await B.read(sessionPath),buildEdit,'cloud lands on original path');
  const sessionConflict=(await listConflicts(await boundStateDir(await realpath(B.root)))).find(item=>item.path===sessionPath)!;
  assert.equal(sessionConflict.local,designEdit,'complete local dual-role copy is preserved');
  assert.equal((await B.mirror.resolveConflict(sessionPath,'keep_local',undefined)).status,'resolved');
  assert.equal((await A.mirror.sync(true)).ok,true);
  assert.equal(await A.read(sessionPath),designEdit,'explicit resolution, no automatic region merge');
  await A.remove('.vibe/sessions/ses_a/current-session.md');
  assert.equal((await A.mirror.sync(true)).ok,true);
  assert.equal((await B.mirror.sync(true)).ok,true);
  await assert.rejects(()=>B.read('.vibe/sessions/ses_a/current-session.md'));

  await A.write('.vibe/docs/x.md', 'from A');
  assert.equal((await A.mirror.sync(true)).ok, true);
  assert.equal((await B.mirror.sync(true)).ok, true);
  assert.equal(await B.read('.vibe/docs/x.md'), 'from A');

  // The sibling worktree may still be the previous server revision. Verify the
  // new public Skill root whenever that server advertises it; an explicitly
  // selected server must be current rather than silently skipping this check.
  const serverLayout = await readFile(resolve(SERVER, '..', '..', 'shared', 'team-contracts', 'layout.ts'), 'utf8');
  const supportsAgentSkills = serverLayout.includes('PROJECT_SKILL_ROOT = ".agents/skills"');
  if (!supportsAgentSkills && process.env.VIBE_WORKBENCH_SERVER) {
    assert.fail('VIBE_WORKBENCH_SERVER does not implement the .agents/skills contract');
  }
  if (!supportsAgentSkills) t.diagnostic('server revision predates .agents/skills; run this check with VIBE_WORKBENCH_SERVER pointing at the r1 server');
  else {
    await A.write('.agents/skills/project-demo/SKILL.md', '# Project demo\n');
    await A.write('.opencode/skill/legacy-demo/SKILL.md', '# Legacy path\n');
    const aSkill = await A.mirror.sync(true);
    assert.equal(aSkill.ok, true, String(aSkill.lastError));
    const bSkill = await B.mirror.sync(true);
    assert.equal(bSkill.ok, true, String(bSkill.lastError));
    assert.equal(await B.read('.agents/skills/project-demo/SKILL.md'), '# Project demo\n');
    await assert.rejects(() => B.read('.opencode/skill/legacy-demo/SKILL.md'));
  }

  await A.write('.vibe/progress.md', 'A edit');
  await B.write('.vibe/progress.md', 'B edit');
  assert.equal((await A.mirror.sync(true)).ok, true);
  const bc = await B.mirror.sync(true);
  assert.equal(bc.ok, true, String(bc.lastError));
  assert.equal(bc.conflicts, 1);
  assert.equal(await B.read('.vibe/progress.md'), 'A edit');
  const conflicts = await listConflicts(await boundStateDir(await realpath(B.root)));
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].local, 'B edit');
  const res = await B.mirror.resolveConflict('.vibe/progress.md', 'keep_local', undefined);
  assert.equal(res.status, 'resolved');
  assert.equal(await B.read('.vibe/progress.md'), 'B edit');
  assert.equal((await A.mirror.sync(true)).ok, true);
  assert.equal(await A.read('.vibe/progress.md'), 'B edit');

  await A.remove('.vibe/docs/x.md');
  assert.equal((await A.mirror.sync(true)).ok, true);
  assert.equal((await B.mirror.sync(true)).ok, true);
  await assert.rejects(() => B.read('.vibe/docs/x.md'));
  // Real HTTP and both clients preserve byte content, including NUL.
  const large='\0'.repeat(1024*1024-5)+'\ufeff\r\n';await A.write('.vibe/docs/large.md',large);assert.equal((await A.mirror.sync(true)).ok,true);assert.equal((await B.mirror.sync(true)).ok,true);assert.equal(await B.read('.vibe/docs/large.md'),large);
  // Lag behind >200 changes, including history pruning and deletion/recreation.
  const ws=(await new TeamClient(serverUrl,key).request('/connect','POST',{})).workspace.id;const client=new TeamClient(serverUrl,key);const path=`/workspaces/${ws}/documents/${encodeURIComponent('.vibe/docs/history.md')}`;
  let version=0;for(let i=0;i<205;i++){const r=await client.request(path,'PUT',{content:`history ${i}`},{'if-match':String(version)});version=r.version;}
  version=(await client.request(path,'DELETE',undefined,{'if-match':String(version)})).version;
  version=(await client.request(path,'PUT',{content:'recreated'},{'if-match':String(version)})).version;
  const before=B.mirror.status().cursor;assert.equal((await B.mirror.sync(true,undefined,60000)).ok,true);assert.equal(await B.read('.vibe/docs/history.md'),'recreated');assert.ok(B.mirror.status().cursor-before>200);assert.equal((await client.request(path)).version,version);
  assert.equal((await B.mirror.sync(true)).ok,true);assert.equal((await client.request(path)).version,version);
  // Import from an existing local root, bind a fresh root, compare bytes.
  const source=join(base,'import-source');await mkdir(join(source,'.vibe'),{recursive:true});await writeFile(join(source,'AGENTS.md'),'\ufeffimported\r\n');await writeFile(join(source,'.vibe/progress.md'),'progress\0');
  const imported=await importWorkspace(source,'Imported','engineering-dev',serverUrl,ADMIN);const target=join(base,'import-target');await mkdir(target);await connectWorkspace(target,{serverUrl,key:imported.key});const im=new TeamMirror(target);assert.equal((await im.sync(true)).ok,true);
  for(const rel of ['AGENTS.md','.vibe/progress.md'])assert.deepEqual(await readFile(join(source,rel)),await readFile(join(target,rel)));
  // Different workspace retains no previous cursor; rebind same workspace resumes its own cursor.
  const aState=await boundStateDir(A.root);const saved=await readFile(join(aState,'manifest.json'),'utf8');const dir=stateDir(A.root);
  await withStateLock(dir,()=>clearDeviceBinding(dir));await connectWorkspace(A.root,{serverUrl,key:imported.key});const bState=await boundStateDir(A.root);assert.notEqual(aState,bState);await assert.rejects(readFile(join(bState,'manifest.json')));
  await withStateLock(dir,()=>clearDeviceBinding(dir));await connectWorkspace(A.root,{serverUrl,key});assert.equal(await boundStateDir(A.root),aState);assert.equal(await readFile(join(aState,'manifest.json'),'utf8'),saved);
  assert.equal(out.includes(key), false);
  assert.equal(out.includes(ADMIN), false);
});
