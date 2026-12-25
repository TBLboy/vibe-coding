import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/manage-plugin.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HAS_CODEX = process.platform !== "win32" && spawnSync("which", ["codex"]).status === 0;

test("manage-plugin.mjs parses as a module", () => {
  execFileSync(process.execPath, ["--check", SCRIPT]);
});

test("manage-plugin.mjs rejects an unknown or missing action without ever touching codex or the OS service", () => {
  for (const args of [[], ["bogus"], ["Install"]]) {
    const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Expected install or uninstall/u);
  }
});

test(
  "manage-plugin.mjs install/uninstall round-trips through the real Codex CLI in an isolated CODEX_HOME",
  { skip: !HAS_CODEX ? "no `codex` binary on PATH; the full round trip was verified manually against the real CLI for P5, see .vibe/docs/verification/codex-p5-installer-20261215.md" : false },
  async (t) => {
    // `codex` itself refuses to operate under the OS's volatile per-process tmpdir (`os.tmpdir()`
    // on macOS, e.g. /var/folders/...; observed: "Refusing to create helper binaries under
    // temporary dir"); /tmp directly is what was verified to work.
    const base = await mkdtemp(join("/tmp", "vibe-manage-script-"));
    const codexHome = join(base, "codex-home");
    await mkdir(codexHome, { recursive: true });
    const env = { ...process.env, CODEX_HOME: codexHome, VIBE_STATE_HOME: join(codexHome, "vibe-worklog"), VIBE_WORKBENCH_LAUNCHD_DIR: join(base, "launchd") };
    const run = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, env, encoding: "utf8", timeout: 60_000 });

    let removed = false;
    t.after(async () => {
      if (!removed && process.platform === "darwin") {
        const cleanup = spawnSync(process.execPath, [join(ROOT, "scripts", "vibe.mjs"), "workbench", "service-uninstall"], { env, encoding: "utf8", timeout: 60_000 });
        assert.equal(cleanup.status, 0, `Isolated service cleanup failed; inspect ${base}: ${cleanup.stderr}`);
      }
      await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    const installed = run("install");
    assert.equal(installed.status, 0, installed.stderr);
    assert.match(installed.stdout, /Trust all hooks/u);

    const list = JSON.parse(execFileSync("codex", ["plugin", "list", "--json"], { encoding: "utf8", env })) as { installed: Array<{ pluginId: string }> };
    assert.ok(list.installed.some(entry => entry.pluginId === "vibe-coding@vibe-coding-codex"), "the plugin shows up as installed");

    const uninstalled = run("uninstall");
    assert.equal(uninstalled.status, 0, uninstalled.stderr);
    removed = true;

    const marketplaces = execFileSync("codex", ["plugin", "marketplace", "list"], { encoding: "utf8", env });
    assert.doesNotMatch(marketplaces, /vibe-coding-codex/u, "uninstall also removes the marketplace entry, not only the plugin cache");
  },
);
