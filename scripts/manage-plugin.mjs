#!/usr/bin/env node
// The marketplace installs the package; this entry also manages the OS service.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const selector = "vibe-coding@vibe-coding-local";
const runCodex = (...args) => JSON.parse(execFileSync("codex", ["plugin", ...args, "--json"], { encoding: "utf8" }));
const runService = (path, script) => execFileSync(process.execPath, [join(path, "scripts", script)], { stdio: "inherit" });
try {
  if (process.argv[2] === "install") {
    runCodex("marketplace", "add", root);
    const installation = runCodex("add", selector);
    if (installation.pluginId !== selector || !installation.installedPath) throw new Error("Unexpected marketplace install result");
    runService(installation.installedPath, "install-plugin.mjs");
    console.log("Installed " + selector + " " + installation.version);
  } else if (process.argv[2] === "uninstall") {
    runService(root, "uninstall-plugin.mjs");
    runCodex("remove", selector);
    console.log("Uninstalled " + selector + "; project data retained");
  } else throw new Error("Expected install or uninstall");
} catch (e) { console.error(e.message); process.exitCode = 1; }
