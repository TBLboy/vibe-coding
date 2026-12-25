import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const SKILLS = ["clarify", "decompose", "implement", "spec", "workbench"];
const INSTALLED_ENTRIES = [".codex-plugin", "hooks.json", "context", "skills", "scripts/vibe.mjs", "dist"];
/** Display width: CJK characters and full-width punctuation take two columns. */
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u;

function displayWidth(text: string): number {
  let width = 0;
  for (const character of text) width += WIDE.test(character) ? 2 : 1;
  return width;
}

/** The `---` block at the top of a Markdown file as a flat key/value record. */
function frontmatter(markdown: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(markdown);
  assert.ok(match, "the file starts with a frontmatter block");
  const entries = match[1]!.split(/\r?\n/u).filter(Boolean).map((line) => {
    const separator = line.indexOf(":");
    assert.ok(separator > 0, `frontmatter line is key: value: ${line}`);
    return [line.slice(0, separator).trim(), line.slice(separator + 1).trim()] as const;
  });
  const record = Object.fromEntries(entries);
  assert.equal(Object.keys(record).length, entries.length, "no frontmatter key appears twice");
  return record;
}

async function directories(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
}

async function filesBelow(dir: string, relative = ""): Promise<string[]> {
  const entries = await readdir(join(dir, relative), { withFileTypes: true });
  const files = await Promise.all(entries.map(async (entry) => {
    const path = relative ? join(relative, entry.name) : entry.name;
    return entry.isDirectory() ? filesBelow(dir, path) : [path];
  }));
  return files.flat();
}

test("plugin manifest, package and CLI agree on the plugin name and version", async () => {
  const manifest = JSON.parse(await readFile(join(root, ".codex-plugin", "plugin.json"), "utf8"));
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const cli = await readFile(join(root, "runtime", "cli.ts"), "utf8");
  assert.equal(manifest.name, "vibe-coding");
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/u);
  assert.equal(manifest.version, pkg.version, "package.json carries the same version");
  assert.ok(cli.includes(`const VERSION = "${manifest.version}"`), "runtime/cli.ts carries the same version");
  assert.equal(manifest.hooks, "./hooks.json", "the manifest points at the hooks file");
  assert.equal(Object.keys(manifest).some(key => /mcp/iu.test(key)), false, "the plugin declares no MCP server");
  assert.equal(manifest.version, "1.0.0", "the current Codex release of the plugin");
});

test("the plugin ships exactly one hook: SessionStart runs the session-start command", async () => {
  const hooks = JSON.parse(await readFile(join(root, "hooks.json"), "utf8"));
  assert.deepEqual(Object.keys(hooks), ["hooks"]);
  assert.deepEqual(Object.keys(hooks.hooks), ["SessionStart"], "no other hook event is declared");
  assert.equal(hooks.hooks.SessionStart.length, 1);
  assert.deepEqual(hooks.hooks.SessionStart[0], {
    // Codex runs hook handlers as a single shell command string; there is no `args` field
    // (real sample: the figma plugin's hooks.json). The hook process cwd is the session
    // workspace, not the plugin root (P8 real-machine finding), so the script is located
    // through the ${PLUGIN_ROOT} placeholder, which Codex expands before handing the command
    // to the shell (0.180.0-alpha.5.1 on Windows runs hooks in PowerShell, where the bare
    // $PLUGIN_ROOT form is an undefined variable and the hook exits with code 1).
    hooks: [{ type: "command", command: "node \"${PLUGIN_ROOT}/scripts/vibe.mjs\" hook session-start", timeout: 3 }],
  });
});

test("hooks.json is byte-stable across versions, so an upgrade never re-triggers Codex's hook trust prompt (D-04)", async () => {
  // Pinned to the canonical LF bytes rather than the parsed shape: Codex hashes the file content to decide
  // whether a previously trusted hook still is (M0 probe #8/#9). Any change here — even
  // whitespace — invalidates every installed user's trust record. Changing this file on
  // purpose is fine, but update this hash deliberately, not as a side effect of something else.
  // A Windows checkout (core.autocrlf) has CRLF, so normalize the line endings back to the
  // canonical LF bytes Git stores before hashing.
  const raw = (await readFile(join(root, "hooks.json"), "utf8")).replace(/\r\n/gu, "\n");
  const digest = createHash("sha256").update(raw).digest("hex");
  assert.equal(digest, "cab7dd0a74256d05c853a4510fc5c0dbe13c2dab2c3ef6549d280a2a4d73433c", "hooks.json bytes changed; this is a trust-breaking change for every installed user");
});

test("the reviewer contract states the read-only constraint as a self-imposed rule, not a host-enforced frontmatter", async () => {
  const contract = await readFile(join(root, "skills", "implement", "references", "reviewer-contract.md"), "utf8");
  assert.equal(/^---/u.test(contract), false, "the contract is plain prose inlined into a prompt, not a host-recognized agent manifest with frontmatter");
  assert.match(contract, /Read、Grep、Glob/u, "the contract names the allowed read/search operations");
  assert.match(contract, /不是宿主强制/u, "the contract discloses that the constraint is a duty, not a host guarantee");
  for (const forbidden of ["不执行命令", "不修改任何文件", "不委派"]) {
    assert.ok(contract.includes(forbidden), `the contract rules out ${forbidden}`);
  }
});

test("skills/ holds the five stage methods, each with a name and a description only", async () => {
  assert.deepEqual(await directories(join(root, "skills")), SKILLS, "no route Skill and no other directory");
  const entries = await readdir(join(root, "skills"), { withFileTypes: true });
  assert.equal(entries.every(entry => entry.isDirectory()), true, "skills/ holds directories only");
  const descriptions: Record<string, string> = {};
  for (const skill of SKILLS) {
    const metadata = frontmatter(await readFile(join(root, "skills", skill, "SKILL.md"), "utf8"));
    assert.deepEqual(Object.keys(metadata).sort(), ["description", "name"], `${skill}: only name and description`);
    assert.equal(metadata.name, skill, `${skill}: the name equals the directory`);
    assert.ok(displayWidth(metadata.description!) > 0, `${skill}: the description is not empty`);
    descriptions[skill] = metadata.description!;
  }
  assert.equal(new Set(Object.values(descriptions)).size, SKILLS.length, "each Skill has its own description");
});

test("the Skill descriptions fit the context budget of the host", async () => {
  const descriptions: Record<string, string> = {};
  for (const skill of SKILLS) descriptions[skill] = frontmatter(await readFile(join(root, "skills", skill, "SKILL.md"), "utf8")).description!;
  const widths = Object.entries(descriptions).map(([name, text]) => `${name}=${displayWidth(text)}`);
  const total = Object.values(descriptions).reduce((sum, text) => sum + displayWidth(text), 0);
  assert.ok(total < 1500, `descriptions use ${total} of 1500 display columns (${widths.join(", ")})`);
  const protocol = await readFile(join(root, "context", "protocol.md"), "utf8");
  assert.ok(protocol.length <= 3000, `context/protocol.md has ${protocol.length} characters, the limit is 3000`);
});

test("the plugin layout contains only what a Codex plugin needs", async () => {
  const entries = await readdir(root, { withFileTypes: true });
  const names = entries.map(entry => entry.name);
  for (const removed of ["outputStyles", "settings.json"]) {
    assert.equal(names.includes(removed), false, `${removed} is not part of this plugin`);
  }
  // Hidden entries: the manifest directory, the marketplace directory, Git and its ignore file.
  assert.deepEqual(names.filter(name => name.startsWith(".")).sort(), [".agents", ".codex-plugin", ".git", ".gitignore"]);
  assert.equal(names.includes("agents"), false, "no bundled agent definitions; the reviewer contract is inlined as a prompt (D-03)");
  assert.ok(entries.some(entry => entry.isFile() && entry.name === "hooks.json"));
  assert.ok(entries.some(entry => entry.isDirectory() && entry.name === "context"));
});

test("no file outside docs/claude-code/ names the previous host", { skip: "pending P3 (Skill/context de-Claude-ification) and P6 (docs rename); re-enable checking for the Claude host name once both land" }, async (t) => {
  if ((await directories(join(root, "skills"))).join() !== SKILLS.join()) {
    return t.skip("skills/ does not yet contain exactly the five stage methods; the Skills are still being written");
  }
  // Assembled from parts so that this file itself stays free of the name it checks for.
  const previousHost = new RegExp(["cla", "ude"].join(""), "iu");
  // shared/team-contracts is a byte-for-byte copy of the Workbench server contract and keeps the server's wording.
  const scope = ["runtime", "scripts", "skills", "context", "schemas", "tests"];
  const offenders: string[] = [];
  for (const dir of scope) {
    for (const file of await filesBelow(join(root, dir))) {
      if (previousHost.test(await readFile(join(root, dir, file), "utf8"))) offenders.push(join(dir, file));
    }
  }
  for (const file of ["package.json", "README.md", "AGENTS.md", "hooks.json"]) {
    if (previousHost.test(await readFile(join(root, file), "utf8"))) offenders.push(file);
  }
  assert.deepEqual(offenders, [], "runtime, Skills, hooks, context, contracts, tests and the top-level documents describe this host only");
});

test("an installed copy works with only the shipped entries and the compiled runtime", { skip: !existsSync(join(root, "dist", "runtime", "cli.js")) || process.platform === "win32" }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), "vibe-release-"));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const plugin = join(base, "plugin");
  const project = join(base, "project");
  const stateHome = join(base, "state-home");
  await mkdir(plugin, { recursive: true });
  await mkdir(project);
  for (const entry of INSTALLED_ENTRIES) {
    await cp(join(root, entry), join(plugin, entry), { recursive: true });
  }
  const files = (await filesBelow(plugin)).map(path => path.replaceAll("\\", "/"));
  assert.ok(files.includes("dist/runtime/workbench/syncd.js"));
  assert.ok(files.includes("dist/runtime/workbench/service.js"));
  assert.ok(files.includes("dist/runtime/workbench/mirror.js"));
  assert.ok(files.includes("dist/runtime/session-start.js"));
  assert.equal(files.some(path => /\.(?:ts|py)$/u.test(path) || path.startsWith("node_modules/")), false, "the installed copy is compiled and dependency-free");
  // Nothing from the source checkout is needed: no runtime/, shared/, schemas/, tests/ or docs/.
  assert.equal(files.some(path => /^(?:runtime|shared|schemas|tests|docs|node_modules)\//u.test(path)), false);
  assert.deepEqual(files.filter(path => path.startsWith("scripts/")), ["scripts/vibe.mjs"], "the single CLI entry is the only script");

  const script = join(plugin, "scripts", "vibe.mjs");
  const input = join(base, "input.json");
  const env = { ...process.env, VIBE_STATE_HOME: stateHome, VIBE_WORKBENCH_LAUNCHD_DIR: join(base, "launchd"), NODE_OPTIONS: "" };
  const run = async (args: string[], data?: object) => {
    const output = execFileSync(process.execPath, [script, ...args, ...(data ? ["--input", "-"] : [])], { cwd: base, env, encoding: "utf8", input: data ? JSON.stringify(data) : undefined, windowsHide: true });
    return JSON.parse(output) as Record<string, any>;
  };
  const version = await run(["--version"]);
  const manifest = JSON.parse(await readFile(join(plugin, ".codex-plugin", "plugin.json"), "utf8"));
  assert.equal(version.version, manifest.version);
  const prepared = await run(["project", "prepare-init"], { workspaceRoot: project });
  const initialized = await run(["project", "apply-init"], { workspaceRoot: project, previewToken: prepared.previewToken, userApproved: true });
  assert.equal(initialized.created.length, 7);
  let current = await run(["task", "start"], { workspaceRoot: project, task: { id: "release-smoke", title: "Release smoke", goal: "Check independent JS", policy: "balanced", doneWhen: ["CLI runs"] } });
  const transition = (event: object) => run(["task", "transition"], { workspaceRoot: project, taskId: current.task.id, expectedTaskDigest: current.taskDigest, event });
  current = await transition({ type: "begin_implementation" });
  current = await transition({ type: "begin_verification", scope: { kind: "files" }, evidence: { paths: ["AGENTS.md"] } });
  current = await transition({ type: "verification_passed", summary: "Fixture inspected", checks: ["fixture readback"] });
  assert.equal(current.task.status, "completed");
  const fetched = await run(["task", "get"], { workspaceRoot: project, taskId: current.task.id });
  assert.equal(fetched.taskDigest, current.taskDigest);
  assert.equal(fetched.ownership, "codex-owned");
  const status = await run(["workbench", "status"], { workspaceRoot: project });
  assert.equal(status.ok, true);
  assert.equal(status.bound, false);
  assert.equal(status.service.supported, true);
  assert.equal(status.service.installed, false, "the installed copy reports the OS service, it does not register it");
});
