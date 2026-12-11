import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { codexStateRoot } from "./device-state.ts";
import { pluginMarketplace } from "./control.ts";

export const MACOS_SERVICE_LABEL = "com.vibe-coding.syncd";
export const WINDOWS_TASK_NAME = "VibeCodingSyncd";

export type ExecRunner = (file: string, args: string[], options?: { env?: NodeJS.ProcessEnv }) => string;

export interface ServiceOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  nodePath?: string;
  scriptPath?: string;
  exec?: ExecRunner;
  uid?: number;
}

export interface ServiceStatus {
  platform: NodeJS.Platform;
  supported: boolean;
  manager: "launchd" | "schtasks" | "unsupported";
  label: string;
  installed: boolean;
  loaded: boolean;
  configPath: string | null;
  scriptPath: string;
  configuredScriptPath: string | null;
  matchesCurrentBuild: boolean;
  detail: string;
}

export interface ServiceActionResult {
  ok: boolean;
  platform: NodeJS.Platform;
  manager: "launchd" | "schtasks" | "unsupported";
  label: string;
  configPath: string | null;
  scriptPath: string;
  action: "installed" | "uninstalled" | "unsupported";
  detail: string;
}

function defaultExec(file: string, args: string[], options?: { env?: NodeJS.ProcessEnv }): string {
  return execFileSync(file, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15_000,
    windowsHide: true,
    env: options?.env,
  });
}

export function resolveSyncdScriptPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.VIBE_WORKBENCH_SYNCD_SCRIPT?.trim()) return resolve(env.VIBE_WORKBENCH_SYNCD_SCRIPT.trim());
  const here = dirname(fileURLToPath(import.meta.url));
  const compiled = join(here, "syncd.js");
  if (existsSync(compiled)) return compiled;
  const pluginRoot = env.VIBE_WORKBENCH_PLUGIN_ROOT?.trim();
  if (pluginRoot) {
    const dist = join(pluginRoot, "dist", "runtime", "workbench", "syncd.js");
    if (existsSync(dist)) return dist;
  }
  return join(here, "syncd.ts");
}

export function macOsPlistPath(env: NodeJS.ProcessEnv = process.env): string {
  const overrideDir = env.VIBE_WORKBENCH_LAUNCHD_DIR?.trim();
  const dir = overrideDir ? resolve(overrideDir) : join(homedir(), "Library", "LaunchAgents");
  return join(dir, `${MACOS_SERVICE_LABEL}.plist`);
}

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export interface LaunchdPlistInput {
  label?: string;
  nodePath: string;
  scriptPath: string;
  codexHome: string;
  logPath: string;
  pluginRoot?: string | null;
  marketplace?: string | null;
  pluginName?: string | null;
  pathEnv?: string | null;
}

export function renderLaunchdPlist(input: LaunchdPlistInput): string {
  const label = input.label ?? MACOS_SERVICE_LABEL;
  const programArgs = input.scriptPath.endsWith(".ts")
    ? [input.nodePath, "--experimental-strip-types", input.scriptPath]
    : [input.nodePath, input.scriptPath];
  const envPairs: Array<[string, string]> = [
    ["CODEX_HOME", input.codexHome],
    ["VIBE_WORKBENCH_SYNCD_MANAGED", "launchd"],
  ];
  if (input.pluginRoot) envPairs.push(["VIBE_WORKBENCH_PLUGIN_ROOT", input.pluginRoot]);
  if (input.marketplace) envPairs.push(["VIBE_WORKBENCH_MARKETPLACE", input.marketplace]);
  if (input.pluginName) envPairs.push(["VIBE_WORKBENCH_PLUGIN_NAME", input.pluginName]);
  if (input.pathEnv) envPairs.push(["PATH", input.pathEnv]);

  const argsXml = programArgs.map(arg => `    <string>${xmlEscape(arg)}</string>`).join("\n");
  const envXml = envPairs.map(([k, v]) => `    <key>${xmlEscape(k)}</key>\n    <string>${xmlEscape(v)}</string>`).join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${xmlEscape(label)}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    argsXml,
    "  </array>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    envXml,
    "  </dict>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <dict>",
    "    <key>SuccessfulExit</key>",
    "    <false/>",
    "  </dict>",
    "  <key>ThrottleInterval</key>",
    "  <integer>5</integer>",
    "  <key>StandardOutPath</key>",
    `  <string>${xmlEscape(input.logPath)}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${xmlEscape(input.logPath)}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

export function parseLaunchdScriptPath(plistXml: string): string | null {
  const match = plistXml.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/u);
  if (!match) return null;
  const strings = [...match[1].matchAll(/<string>([^<]+)<\/string>/gu)].map(m => m[1]);
  return strings.find(item => item.endsWith("syncd.js") || item.endsWith("syncd.ts")) ?? null;
}

export function buildWindowsSchtasksCreateArgs(input: {
  taskName?: string;
  nodePath: string;
  scriptPath: string;
}): string[] {
  const taskName = input.taskName ?? WINDOWS_TASK_NAME;
  const tr = input.scriptPath.endsWith(".ts")
    ? `"${input.nodePath}" --experimental-strip-types "${input.scriptPath}"`
    : `"${input.nodePath}" "${input.scriptPath}"`;
  return ["/Create", "/TN", taskName, "/SC", "ONLOGON", "/TR", tr, "/F"];
}

function resolvedCodexHome(env: NodeJS.ProcessEnv): string {
  const configured = env.CODEX_HOME?.trim();
  return configured ? resolve(configured) : join(homedir(), ".codex");
}

function derivedPluginRoot(scriptPath: string, env: NodeJS.ProcessEnv): string | null {
  if (env.VIBE_WORKBENCH_PLUGIN_ROOT?.trim()) return resolve(env.VIBE_WORKBENCH_PLUGIN_ROOT.trim());
  const here = dirname(scriptPath);
  for (const candidate of [resolve(here, "../.."), resolve(here, "../../.."), resolve(here, "../../../..")]) {
    if (existsSync(join(candidate, ".codex-plugin", "plugin.json"))) return candidate;
  }
  return null;
}

export async function installSyncService(options: ServiceOptions = {}): Promise<ServiceActionResult> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const nodePath = options.nodePath ?? process.execPath;
  const scriptPath = options.scriptPath ?? resolveSyncdScriptPath(env);
  const exec = options.exec ?? defaultExec;

  if (platform === "darwin") {
    const plist = macOsPlistPath(env);
    const logPath = join(codexStateRoot(env), "syncd", "launchd.log");
    await mkdir(dirname(plist), { recursive: true });
    await mkdir(dirname(logPath), { recursive: true, mode: 0o700 });
    const xml = renderLaunchdPlist({
      label: MACOS_SERVICE_LABEL,
      nodePath,
      scriptPath,
      codexHome: resolvedCodexHome(env),
      logPath,
      pluginRoot: derivedPluginRoot(scriptPath, env),
      marketplace: pluginMarketplace(env),
      pluginName: env.VIBE_WORKBENCH_PLUGIN_NAME || "vibe-coding",
      pathEnv: env.PATH ?? null,
    });
    await writeFile(plist, xml, { encoding: "utf8", mode: 0o644 });

    const uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0);
    const domain = `gui/${uid}`;
    const target = `${domain}/${MACOS_SERVICE_LABEL}`;
    try { exec("launchctl", ["bootout", target], { env }); } catch { /* not loaded yet */ }
    // A detached worker can hold the singleton lock across a marketplace update.
    // Do not launch a second instance that exits successfully without taking over.
    if (!options.exec && !await (await import("./syncd.ts")).stopSyncd(env)) {
      throw new Error("Could not safely stop the previous sync daemon");
    }
    exec("launchctl", ["bootstrap", domain, plist], { env });
    // RunAtLoad starts the job; a second kickstart -k can interrupt startup.
    return {
      ok: true,
      platform,
      manager: "launchd",
      label: MACOS_SERVICE_LABEL,
      configPath: plist,
      scriptPath,
      action: "installed",
      detail: `Registered and started ${MACOS_SERVICE_LABEL} via launchd`,
    };
  }

  if (platform === "win32") {
    const createArgs = buildWindowsSchtasksCreateArgs({ taskName: WINDOWS_TASK_NAME, nodePath, scriptPath });
    exec("schtasks", createArgs, { env });
    try { exec("schtasks", ["/Run", "/TN", WINDOWS_TASK_NAME], { env }); } catch { /* will start on logon */ }
    return {
      ok: true,
      platform,
      manager: "schtasks",
      label: WINDOWS_TASK_NAME,
      configPath: null,
      scriptPath,
      action: "installed",
      detail: `Registered and started ${WINDOWS_TASK_NAME} via Windows Task Scheduler`,
    };
  }

  return {
    ok: false,
    platform,
    manager: "unsupported",
    label: MACOS_SERVICE_LABEL,
    configPath: null,
    scriptPath,
    action: "unsupported",
    detail: `OS auto-start service is only supported on macOS and Windows (current: ${platform})`,
  };
}

export async function uninstallSyncService(options: ServiceOptions = {}): Promise<ServiceActionResult> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const scriptPath = options.scriptPath ?? resolveSyncdScriptPath(env);
  const exec = options.exec ?? defaultExec;

  if (platform === "darwin") {
    const plist = macOsPlistPath(env);
    const uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0);
    const target = `gui/${uid}/${MACOS_SERVICE_LABEL}`;
    try { exec("launchctl", ["bootout", target], { env }); } catch { /* already unloaded */ }
    await rm(plist, { force: true });
    return {
      ok: true,
      platform,
      manager: "launchd",
      label: MACOS_SERVICE_LABEL,
      configPath: plist,
      scriptPath,
      action: "uninstalled",
      detail: `Stopped and removed ${MACOS_SERVICE_LABEL} (preserved sync-registry and .vibe files)`,
    };
  }

  if (platform === "win32") {
    try { exec("schtasks", ["/End", "/TN", WINDOWS_TASK_NAME], { env }); } catch { /* not running */ }
    try { exec("schtasks", ["/Delete", "/TN", WINDOWS_TASK_NAME, "/F"], { env }); } catch { /* not registered */ }
    return {
      ok: true,
      platform,
      manager: "schtasks",
      label: WINDOWS_TASK_NAME,
      configPath: null,
      scriptPath,
      action: "uninstalled",
      detail: `Stopped and removed ${WINDOWS_TASK_NAME} (preserved sync-registry and .vibe files)`,
    };
  }

  return {
    ok: false,
    platform,
    manager: "unsupported",
    label: MACOS_SERVICE_LABEL,
    configPath: null,
    scriptPath,
    action: "unsupported",
    detail: `OS auto-start service is only supported on macOS and Windows (current: ${platform})`,
  };
}

export async function inspectSyncService(options: ServiceOptions = {}): Promise<ServiceStatus> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const scriptPath = options.scriptPath ?? resolveSyncdScriptPath(env);
  const exec = options.exec ?? defaultExec;

  if (platform === "darwin") {
    const plist = macOsPlistPath(env);
    let installed = false;
    let configuredScriptPath: string | null = null;
    try {
      const xml = await readFile(plist, "utf8");
      installed = true;
      configuredScriptPath = parseLaunchdScriptPath(xml);
    } catch {
      installed = false;
    }
    const uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0);
    const target = `gui/${uid}/${MACOS_SERVICE_LABEL}`;
    let loaded = false;
    try {
      exec("launchctl", ["print", target], { env });
      loaded = true;
    } catch {
      loaded = false;
    }
    const matchesCurrentBuild = Boolean(configuredScriptPath && resolve(configuredScriptPath) === resolve(scriptPath));
    return {
      platform,
      supported: true,
      manager: "launchd",
      label: MACOS_SERVICE_LABEL,
      installed,
      loaded,
      configPath: plist,
      scriptPath,
      configuredScriptPath,
      matchesCurrentBuild,
      detail: installed
        ? (loaded ? (matchesCurrentBuild ? "registered_and_loaded" : "loaded_stale_entry") : "registered_not_loaded")
        : "not_registered",
    };
  }

  if (platform === "win32") {
    let installed = false;
    let loaded = false;
    let configuredScriptPath: string | null = null;
    try {
      const output = exec("schtasks", ["/Query", "/TN", WINDOWS_TASK_NAME, "/V", "/FO", "LIST"], { env });
      installed = true;
      loaded = /Status:\s*Running/iu.test(output);
      const match = output.match(/Task To Run:\s*(.+)$/mu);
      if (match) configuredScriptPath = match[1].trim();
    } catch {
      installed = false;
    }
    const matchesCurrentBuild = Boolean(configuredScriptPath && configuredScriptPath.includes(scriptPath));
    return {
      platform,
      supported: true,
      manager: "schtasks",
      label: WINDOWS_TASK_NAME,
      installed,
      loaded,
      configPath: null,
      scriptPath,
      configuredScriptPath,
      matchesCurrentBuild,
      detail: installed ? (loaded ? "registered_and_running" : "registered_idle") : "not_registered",
    };
  }

  return {
    platform,
    supported: false,
    manager: "unsupported",
    label: MACOS_SERVICE_LABEL,
    configPath: null,
    installed: false,
    loaded: false,
    scriptPath,
    configuredScriptPath: null,
    matchesCurrentBuild: false,
    detail: "unsupported_platform",
  };
}
