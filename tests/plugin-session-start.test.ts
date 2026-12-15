import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { asciiJson, sessionStart } from "../runtime/session-start.ts";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../scripts/vibe.mjs", import.meta.url));

async function fixture(t: { after: (fn: () => unknown) => unknown }) {
  const base = await mkdtemp(join(tmpdir(), "vibe-session-start-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  return base;
}

async function makeVibeProject(root: string) {
  await mkdir(join(root, ".vibe"), { recursive: true });
  await writeFile(join(root, ".vibe", "progress.md"), "# 进度\n");
}

async function git(cwd: string, ...args: string[]) {
  await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd });
}

test("stays silent outside Vibe projects", async (t) => {
  const base = await fixture(t);
  const project = join(base, "plain");
  await mkdir(project);
  assert.equal(await sessionStart({ cwd: project, source: "startup" }), null);
  assert.equal(await sessionStart({ cwd: join(base, "missing"), source: "startup" }), null);
  assert.equal(await sessionStart({ source: "startup" }), null);
  assert.equal(await sessionStart({ cwd: "relative/path", source: "startup" }), null);
});

test("ignores a .vibe directory without the Vibe signature", async (t) => {
  const base = await fixture(t);
  await mkdir(join(base, "decoy", ".vibe"), { recursive: true });
  await writeFile(join(base, "decoy", ".vibe", "config.toml"), "model = \"x\"\n");
  assert.equal(await sessionStart({ cwd: join(base, "decoy"), source: "startup" }), null);
  const nested = join(base, "decoy", "plain");
  await mkdir(nested);
  assert.equal(await sessionStart({ cwd: nested, source: "startup" }), null);
});

test("injects the protocol with the memory root substituted, as ASCII-only JSON", async (t) => {
  const base = await fixture(t);
  const project = join(base, "project");
  await makeVibeProject(project);
  const output = await sessionStart({ cwd: project, source: "clear" });
  assert.ok(output);
  const context = (output.hookSpecificOutput as { additionalContext: string }).additionalContext;
  assert.equal((output.hookSpecificOutput as { hookEventName: string }).hookEventName, "SessionStart");
  assert.ok(context.includes(`记忆根：${project}`), "memory root is substituted");
  assert.ok(!context.includes("{ROOT}"), "no placeholder is left");
  assert.ok(!context.includes("上下文刚被压缩"), "the compact tail is only added after compaction");
  assert.equal(Object.hasOwn(output, "systemMessage"), false);
  const serialized = asciiJson(output);
  assert.ok(/^[\x20-\x7e\s]*$/u.test(serialized), "hook stdout is pure ASCII");
  assert.deepEqual(JSON.parse(serialized), output, "escaping round-trips");
});

test("resume and fork never (re-)build the protocol text, since dedup by the host is unconfirmed", async (t) => {
  const base = await fixture(t);
  const project = join(base, "project");
  await makeVibeProject(project);
  for (const source of ["resume", "fork"]) {
    const output = await sessionStart({ cwd: project, source });
    assert.equal(output, null, `${source} produces no output when the memory root matches the workspace root`);
  }
  for (const source of ["startup", "clear", "compact"]) {
    const output = await sessionStart({ cwd: project, source });
    assert.ok(output && Object.hasOwn(output, "hookSpecificOutput"), `${source} still builds the protocol text`);
  }
});

test("a subdirectory resolves to the memory root of its ancestor", async (t) => {
  const base = await fixture(t);
  const root = join(base, "workspace");
  await makeVibeProject(root);
  const sub = join(root, "repo", "src");
  await mkdir(sub, { recursive: true });
  const output = await sessionStart({ cwd: sub, source: "clear" });
  const context = (output!.hookSpecificOutput as { additionalContext: string }).additionalContext;
  assert.ok(context.includes(`记忆根：${root}`));
  assert.match(String(output!.systemMessage), /记忆根 \S+ 不在会话工作目录内/u, "points out that the memory root is outside the working directory");
});

test("startup announces the memory root; compaction appends the tail", async (t) => {
  const base = await fixture(t);
  await makeVibeProject(base);
  const startup = await sessionStart({ cwd: base, source: "startup" });
  assert.equal(startup!.systemMessage, `Vibe · ${base}`);
  const compact = (await sessionStart({ cwd: base, source: "compact" }))!.hookSpecificOutput as { additionalContext: string };
  assert.ok(compact.additionalContext.includes("上下文刚被压缩"));
  const startupContext = (startup!.hookSpecificOutput as { additionalContext: string }).additionalContext;
  assert.ok(compact.additionalContext.startsWith(startupContext), "the tail follows the unchanged protocol");
  assert.ok(compact.additionalContext.length > startupContext.length);
});

test("the search for a memory root never goes above the home directory", async (t) => {
  const base = await fixture(t);
  const home = join(base, "home");
  const project = join(home, "project");
  await mkdir(project, { recursive: true });
  await makeVibeProject(base);
  assert.equal(await sessionStart({ cwd: project, source: "startup" }, process.env, { home }), null);
});

test("plugin subagents such as the reviewer never receive the protocol: the hook is wired only for SessionStart, never SubagentStart", async () => {
  const hooks = JSON.parse(await readFile(fileURLToPath(new URL("../hooks.json", import.meta.url)), "utf8")) as { hooks: Record<string, unknown> };
  assert.deepEqual(Object.keys(hooks.hooks), ["SessionStart"], "a reviewer subagent is dispatched through SubagentStart, which this plugin never subscribes to");
});

test("a linked worktree shares the memory root of the main worktree", async (t) => {
  const base = await fixture(t);
  const main = join(base, "main");
  await mkdir(main);
  await git(main, "init", "-q");
  await writeFile(join(main, "README.md"), "x\n");
  await git(main, "add", "README.md");
  await git(main, "commit", "-qm", "init");
  await makeVibeProject(main);
  await git(main, "worktree", "add", "-q", join(base, "linked"), "-b", "linked");
  const output = await sessionStart({ cwd: join(base, "linked"), source: "clear" });
  const context = (output!.hookSpecificOutput as { additionalContext: string }).additionalContext;
  assert.ok(context.includes(`记忆根：${main}`));
});

test("two different memory roots are reported as a conflict instead of a guess", async (t) => {
  const base = await fixture(t);
  const main = join(base, "main");
  await mkdir(main);
  await git(main, "init", "-q");
  await makeVibeProject(main);
  await git(main, "add", "-A");
  await git(main, "commit", "-qm", "init");
  await git(main, "worktree", "add", "-q", join(base, "linked"), "-b", "linked");
  const output = await sessionStart({ cwd: join(base, "linked"), source: "resume" });
  assert.equal(Object.hasOwn(output!, "hookSpecificOutput"), false, "no protocol is injected");
  assert.match(String(output!.systemMessage), /冲突/u);
});

/** Run the compiled hook command the way the host does: payload on stdin, JSON or nothing on stdout. */
function hook(stdin: string, cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "hook", "session-start"], { env, cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => resolve({ code: code ?? -1, stdout, stderr }));
    child.stdin.end(stdin);
  });
}

test("the CLI hook command prints one ASCII JSON line for a Vibe project and always exits 0", async (t) => {
  const base = await fixture(t);
  const project = join(base, "project");
  await makeVibeProject(project);

  const injected = await hook(JSON.stringify({ cwd: project, source: "startup" }), project);
  assert.equal(injected.code, 0);
  assert.equal(injected.stderr, "");
  assert.ok(injected.stdout.endsWith("\n") && injected.stdout.trimEnd().split("\n").length === 1, "exactly one line");
  assert.ok(/^[\x20-\x7e\n]*$/u.test(injected.stdout), "stdout is pure ASCII");
  const parsed = JSON.parse(injected.stdout) as { systemMessage: string; hookSpecificOutput: { additionalContext: string } };
  assert.equal(parsed.systemMessage, `Vibe · ${project}`);
  assert.ok(parsed.hookSpecificOutput.additionalContext.includes(`记忆根：${project}`));
});

test("the CLI hook command is silent without a Vibe project, without a payload, or with a broken payload", async (t) => {
  const base = await fixture(t);
  const project = join(base, "project");
  await makeVibeProject(project);
  const silent = { code: 0, stdout: "", stderr: "" };

  assert.deepEqual(await hook(JSON.stringify({ cwd: join(base, "plain"), source: "startup" }), base), silent);
  assert.deepEqual(await hook("", project), silent);
  assert.deepEqual(await hook("not json", project), silent);
  assert.deepEqual(await hook(JSON.stringify({ cwd: project, source: "resume" }), project), silent, "resume builds neither protocol text nor a message when nothing else applies");
  assert.deepEqual(await hook(JSON.stringify({ cwd: join(base, "missing"), source: "startup" }), base), silent);
});

test("the injected context depends only on the memory root and the source, so the host can de-duplicate it", async (t) => {
  const base = await fixture(t);
  const root = join(base, "workspace");
  await makeVibeProject(root);
  await mkdir(join(root, "repo", "src"), { recursive: true });
  const contextOf = async (cwd: string, source: string) =>
    (await sessionStart({ cwd, source }))!.hookSpecificOutput as unknown;
  const first = await contextOf(root, "startup");
  assert.deepEqual(await contextOf(root, "startup"), first, "repeated for the same directory");
  assert.deepEqual(await contextOf(join(root, "repo", "src"), "startup"), first, "from a subdirectory");
  assert.notDeepEqual(await contextOf(root, "compact"), first, "compaction adds the tail");
});

test("a symlinked working directory is not reported as lying outside the memory root", async (t) => {
  const base = await fixture(t);
  const real = join(base, "real-project");
  await makeVibeProject(real);
  const link = join(base, "linked-project");
  await symlink(real, link, "dir");
  const output = await sessionStart({ cwd: link, source: "startup" });
  assert.equal(output!.systemMessage, `Vibe · ${await realpath(real)}`, "only the startup line, no /add-dir hint");
});

test("a foreign .vibe entry above the home directory never makes the hook speak", async (t) => {
  const base = await fixture(t);
  const home = join(base, "home");
  await mkdir(join(home, "plain"), { recursive: true });
  await symlink(base, join(home, ".vibe"), "dir");
  assert.equal(await sessionStart({ cwd: join(home, "plain"), source: "startup" }, process.env, { home }), null);
  const project = join(home, "project");
  await makeVibeProject(project);
  assert.ok(await sessionStart({ cwd: project, source: "startup" }, process.env, { home }), "a real project below it still gets the protocol");
});

test("the hook waits for a payload that arrives late, stays silent when none arrives, and fails open without its protocol files", async (t) => {
  const base = await fixture(t);
  const project = join(base, "project");
  await makeVibeProject(project);
  const payload = JSON.stringify({ cwd: project, source: "startup" });

  const late = await new Promise<{ code: number; stdout: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "hook", "session-start"], { cwd: base });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.on("error", reject);
    child.on("close", code => resolve({ code: code ?? -1, stdout }));
    setTimeout(() => child.stdin.write(payload), 300);
    setTimeout(() => child.stdin.end(), 400);
  });
  assert.equal(late.code, 0);
  assert.equal(JSON.parse(late.stdout).systemMessage, `Vibe · ${project}`);

  // Stdin stays open and empty: the hook gives up well inside the host timeout and prints nothing.
  const started = Date.now();
  const abandoned = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "hook", "session-start"], { cwd: base });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => resolve({ code: code ?? -1, stdout, stderr }));
  });
  assert.deepEqual(abandoned, { code: 0, stdout: "", stderr: "" });
  assert.ok(Date.now() - started < 2_500, "returns before the host's 3 second hook timeout");

  // A broken installation (protocol files missing) must not break the session.
  const installed = join(base, "installed");
  await mkdir(installed);
  const sourceRoot = fileURLToPath(new URL("..", import.meta.url));
  await cp(sourceRoot, installed, {
    recursive: true,
    filter: source => !/^(?:node_modules|\.git|runtime|tests|docs|shared|schemas)(?:[\\/]|$)/u.test(source.slice(sourceRoot.length)),
  });
  await rm(join(installed, "context"), { recursive: true, force: true });
  const broken = await new Promise<{ code: number; stdout: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [join(installed, "scripts", "vibe.mjs"), "hook", "session-start"], { cwd: project });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.on("error", reject);
    child.on("close", code => resolve({ code: code ?? -1, stdout }));
    child.stdin.end(payload);
  });
  assert.equal(broken.code, 0, "a broken hook never fails the session");
  assert.equal(broken.stdout, "", "and never prints an error into the session");
});
