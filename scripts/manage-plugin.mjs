#!/usr/bin/env node
// Registers or unregisters this plugin with Codex's own plugin manager, and chains the
// existing `workbench service-install`/`service-uninstall` CLI commands so the OS sync
// service tracks the same lifecycle. Interface inspired by the pre-rebuild scripts
// (install-plugin.mjs, uninstall-plugin.mjs, manage-plugin.mjs at commit 8e637c4); this
// implementation is new and merges them into one script, reusing the CLI's own service
// commands instead of duplicating that logic (regression spec §5.4).
//
// Exact `codex plugin` subcommands and JSON shapes below were verified against the real
// Codex CLI (0.176.0-alpha.10) in an isolated CODEX_HOME, not assumed from the old scripts:
// `codex plugin add <selector> --json` returns {pluginId, name, marketplaceName, version,
// installedPath, authPolicy}; `codex plugin remove <selector> --json` removes the plugin
// cache but NOT the marketplace entry; `codex plugin marketplace remove <name> --json` is
// a separate, required step to leave no marketplace residue.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const MARKETPLACE = "vibe-coding-codex";
const SELECTOR = `vibe-coding@${MARKETPLACE}`;

const runCodex = (...args) => JSON.parse(execFileSync("codex", ["plugin", ...args, "--json"], { encoding: "utf8" }));
const runVibe = (installedRoot, ...args) => execFileSync(process.execPath, [join(installedRoot, "scripts", "vibe.mjs"), ...args], { stdio: "inherit" });

function install() {
  execFileSync("codex", ["plugin", "marketplace", "add", root], { stdio: "inherit" });
  const installation = runCodex("add", SELECTOR);
  if (installation.pluginId !== SELECTOR || !installation.installedPath) {
    throw new Error(`Unexpected marketplace install result: ${JSON.stringify(installation)}`);
  }
  runVibe(installation.installedPath, "workbench", "service-install");
  console.log(`Installed ${SELECTOR} ${installation.version}.`);
  console.log('Start a Codex session in this project and accept the "Trust all hooks" prompt; until it is trusted, SessionStart never runs and this plugin injects no context (run `workbench doctor` to check).');
}

function uninstall() {
  runVibe(root, "workbench", "service-uninstall");
  runCodex("remove", SELECTOR);
  runCodex("marketplace", "remove", MARKETPLACE);
  console.log(`Uninstalled ${SELECTOR}; .vibe/ and project data are untouched.`);
  console.log('Whether Codex also clears this plugin\'s [hooks.state] trust entry from config.toml on removal is not independently verified here; if `workbench doctor` or a stale entry in ~/.codex/config.toml concerns you, remove the matching [hooks.state."vibe-coding@vibe-coding-codex:..."] section by hand.');
}

try {
  const action = process.argv[2];
  if (action === "install") install();
  else if (action === "uninstall") uninstall();
  else throw new Error("Expected install or uninstall");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
