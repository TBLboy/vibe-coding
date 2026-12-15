import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { codexHome } from "./device-state.ts";

export const HOOK_TRUST_MARKETPLACE = "vibe-coding@vibe-coding-codex";

/**
 * Codex stores hook trust as `[hooks.state."<plugin>@<marketplace>:<hook file>:<event>:<group>:<index>"]`
 * (M0 probe, .vibe/docs/verification/codex-workbench-m0-20261209.md #8). The exact group/index
 * numbering under this plugin's root-level hooks.json has never been exercised against a real
 * trust prompt, and the hash algorithm behind `trusted_hash`/`trusted_content_hash` is unconfirmed,
 * so this only looks for a matching section header by substring, it does not verify any hash.
 * A match means "Codex recorded a trust decision for this hook at some point", not "the current
 * hooks.json content is still trusted" — Codex itself re-prompts when the content changes.
 */
export async function inspectHookTrust(env: NodeJS.ProcessEnv = process.env): Promise<{ trusted: boolean; detail: string }> {
  const configPath = join(codexHome(env), "config.toml");
  let content: string;
  try {
    content = await readFile(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { trusted: false, detail: `No ${configPath}; this plugin's hook has not been trusted yet` };
    }
    throw error;
  }
  const trusted = content
    .split(/\r?\n/u)
    .some(line => /^\[hooks\.state\./u.test(line)
      && line.includes(HOOK_TRUST_MARKETPLACE)
      && line.includes("hooks.json")
      // Real Codex (0.176) writes the event as session_start; the M0 probe saw SessionStart.
      && line.toLowerCase().replace(/_/gu, "").includes("sessionstart"));
  return trusted
    ? { trusted: true, detail: `${configPath} records a trust decision for this plugin's SessionStart hook` }
    : { trusted: false, detail: `${configPath} has no [hooks.state] entry for this plugin's SessionStart hook` };
}
