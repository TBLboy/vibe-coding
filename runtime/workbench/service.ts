import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIdentity, type BuildIdentity } from "../build-info.ts";
import { stateHome } from "./device-state.ts";

/** Own label: never shared with a sync service of another host plugin. */
export const MACOS_SERVICE_LABEL = "com.vibe-coding.claude.syncd";
export const WINDOWS_TASK_NAME = "VibeCodingClaudeSyncd";

export type ExecRunner = (file: string, args: string[], options?: { env?: NodeJS.ProcessEnv }) => string;

export interface ServiceOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  nodePath?: string;
  scriptPath?: string;
  exec?: ExecRunner;
  uid?: number;
  /** Directory to copy to the stable location; defaults to the `dist/` that contains the running code. */
  distDir?: string | null;
}

export interface ServiceStatus {
  platform: NodeJS.Platform;
  supported: boolean;
  manager: "launchd" | "schtasks" | "unsupported";
  label: string;
  installed: boolean;
  loaded: boolean;
  configPath: string | null;
  /** Entry the service would run for the current build: the stable copy of this version. */
  scriptPath: string;
  configuredScriptPath: string | null;
  /** Absolute path of the interpreter written into the service definition. */
  configuredNodePath: string | null;
  nodePathExists: boolean | null;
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

/** The sync service entry of the running code: the compiled file next to this module, or the source in a source checkout. */
export function resolveSyncdScriptPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.VIBE_WORKBENCH_SYNCD_SCRIPT?.trim()) return resolve(env.VIBE_WORKBENCH_SYNCD_SCRIPT.trim());
  const here = dirname(fileURLToPath(import.meta.url));
  const compiled = join(here, "syncd.js");
  if (existsSync(compiled)) return compiled;
  return join(here, "syncd.ts");
}

/** The service never points into a plugin cache, which the host may clean up. It runs a copy kept under the state root. */
export function stableRuntimeDir(env: NodeJS.ProcessEnv = process.env, identity: BuildIdentity = buildIdentity()): string {
  return join(stateHome(env), "runtime", identity.version ?? "source");
}

export function stableSyncdScriptPath(env: NodeJS.ProcessEnv = process.env, identity: BuildIdentity = buildIdentity()): string {
  return join(stableRuntimeDir(env, identity), "dist", "runtime", "workbench", "syncd.js");
}

function inside(base: string, target: string): boolean {
  const rel = relative(resolve(base), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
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
  stateRoot: string;
  logPath: string;
  pathEnv?: string | null;
}

export function renderLaunchdPlist(input: LaunchdPlistInput): string {
  const label = input.label ?? MACOS_SERVICE_LABEL;
  const programArgs = input.scriptPath.endsWith(".ts")
    ? [input.nodePath, "--experimental-strip-types", input.scriptPath, "--state-root", input.stateRoot]
    : [input.nodePath, input.scriptPath, "--state-root", input.stateRoot];
  const envPairs: Array<[string, string]> = [
    ["VIBE_WORKBENCH_SYNCD_MANAGED", "launchd"],
  ];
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

/** Every `<string>` of ProgramArguments, in order: [interpreter, script, ...arguments]. */
export function parseLaunchdProgramArguments(plistXml: string): string[] {
  const match = plistXml.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/u);
  if (!match) return [];
  return [...match[1].matchAll(/<string>([^<]*)<\/string>/gu)].map(m => m[1]!);
}

export function parseLaunchdScriptPath(plistXml: string): string | null {
  return parseLaunchdProgramArguments(plistXml).find(item => item.endsWith("syncd.js") || item.endsWith("syncd.ts")) ?? null;
}

export function parseLaunchdLabel(plistXml: string): string | null {
  return plistXml.match(/<key>Label<\/key>\s*<string>([^<]*)<\/string>/u)?.[1] ?? null;
}

export function buildWindowsSchtasksCreateArgs(input: {
  taskName?: string;
  nodePath: string;
  scriptPath: string;
  stateRoot: string;
}): string[] {
  const taskName = input.taskName ?? WINDOWS_TASK_NAME;
  const tr = input.scriptPath.endsWith(".ts")
    ? `"${input.nodePath}" --experimental-strip-types "${input.scriptPath}" --state-root "${input.stateRoot}"`
    : `"${input.nodePath}" "${input.scriptPath}" --state-root "${input.stateRoot}"`;
  // No /F: an existing task is checked for ownership and deleted first, so the forced overwrite never touches a foreign task.
  return ["/Create", "/TN", taskName, "/SC", "ONLOGON", "/TR", tr];
}

/**
 * Copy the compiled runtime to `<state root>/runtime/<version>/dist/` and return the
 * service entry inside that copy. The service must not point into a plugin cache,
 * which the host may clean up: a missing script under KeepAlive restarts every few seconds.
 * Source checkouts and tests pass `distDir: null` to keep the given entry.
 */
async function installStableCopy(scriptPath: string, env: NodeJS.ProcessEnv, distDirOption?: string | null): Promise<string> {
  if (distDirOption === null) return scriptPath;
  const runtimeDir = stableRuntimeDir(env);
  if (inside(runtimeDir, scriptPath)) return scriptPath;
  const compiled = join("dist", "runtime", "workbench", "syncd.js");
  const distDir = distDirOption ?? (scriptPath.endsWith(compiled) ? resolve(scriptPath, "..", "..", "..") : null);
  if (!distDir) return scriptPath;
  // Copy first, swap second: a failed copy must never remove the runtime a registered service still points at.
  const stableDist = join(runtimeDir, "dist");
  const staging = join(runtimeDir, "dist.new");
  await rm(staging, { recursive: true, force: true });
  await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
  await cp(distDir, staging, { recursive: true });
  await rm(stableDist, { recursive: true, force: true });
  await rename(staging, stableDist);
  return stableSyncdScriptPath(env);
}

async function assertOwnedMacService(env: NodeJS.ProcessEnv): Promise<void> {
  const plist = macOsPlistPath(env);
  let xml: string;
  try { xml = await readFile(plist, "utf8"); }
  catch { return; }
  const label = parseLaunchdLabel(xml);
  const script = parseLaunchdScriptPath(xml);
  const owned = label === MACOS_SERVICE_LABEL && script !== null && inside(join(stateHome(env), "runtime"), resolve(script));
  if (!owned) {
    throw new Error(`${plist} belongs to another installation and was left untouched; remove it yourself before installing this service`);
  }
}

/** Split one CSV record, honouring quoted fields that contain commas or doubled quotes. */
function csvRecord(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { fields.push(field); field = ""; }
    else field += c;
  }
  fields.push(field);
  return fields;
}

/**
 * The command of a scheduled task, read from `schtasks /Query /V /FO CSV`.
 * CSV never wraps long commands and its column order does not depend on the UI
 * language; "Task To Run" is the ninth column.
 */
function windowsTaskRecord(output: string): string[] {
  const lines = output.split(/\r?\n/u).filter(line => line.trim().length > 0);
  return lines.length > 1 ? csvRecord(lines[1]!) : [];
}

function windowsTaskToRun(output: string): string | null {
  return windowsTaskRecord(output)[8]?.trim() || null;
}

function assertOwnedWindowsTask(exec: ExecRunner, env: NodeJS.ProcessEnv): void {
  let existing: string;
  try { existing = exec("schtasks", ["/Query", "/TN", WINDOWS_TASK_NAME, "/V", "/FO", "CSV"], { env }); }
  catch { return; }
  const toRun = windowsTaskToRun(existing);
  if (!toRun || !toRun.includes(stableRuntimeDir(env))) {
    throw new Error(`Scheduled task ${WINDOWS_TASK_NAME} belongs to another installation and was left untouched; remove it yourself before installing this service`);
  }
}

export async function installSyncService(options: ServiceOptions = {}): Promise<ServiceActionResult> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const nodePath = options.nodePath ?? process.execPath;
  const exec = options.exec ?? defaultExec;
  const stateRoot = stateHome(env);

  // Refuse before touching anything: a service definition that belongs to another
  // installation must not be overwritten, unloaded or preceded by a runtime copy.
  if (platform === "darwin") await assertOwnedMacService(env);
  if (platform === "win32") assertOwnedWindowsTask(exec, env);

  const scriptPath = await installStableCopy(options.scriptPath ?? resolveSyncdScriptPath(env), env, options.distDir);

  if (platform === "darwin") {
    const plist = macOsPlistPath(env);
    const logPath = join(stateHome(env), "syncd", "launchd.log");
    await mkdir(dirname(plist), { recursive: true });
    await mkdir(dirname(logPath), { recursive: true, mode: 0o700 });
    const xml = renderLaunchdPlist({
      label: MACOS_SERVICE_LABEL,
      nodePath,
      scriptPath,
      stateRoot,
      logPath,
      pathEnv: env.PATH ?? null,
    });
    await writeFile(plist, xml, { encoding: "utf8", mode: 0o644 });

    const uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0);
    const domain = `gui/${uid}`;
    const target = `${domain}/${MACOS_SERVICE_LABEL}`;
    // A detached daemon can hold the singleton lock; do not start a second instance that exits without taking over.
    if (!options.exec && !await (await import("./syncd.ts")).stopSyncd(env)) {
      throw new Error("Could not safely stop the previous sync daemon");
    }
    try { exec("launchctl", ["bootout", target], { env }); } catch { /* not loaded yet */ }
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
    const createArgs = buildWindowsSchtasksCreateArgs({ taskName: WINDOWS_TASK_NAME, nodePath, scriptPath, stateRoot });
    // The ownership check above passed, so the existing task is this installation's own and is replaced.
    try { exec("schtasks", ["/End", "/TN", WINDOWS_TASK_NAME], { env }); } catch { /* not running */ }
    try { exec("schtasks", ["/Delete", "/TN", WINDOWS_TASK_NAME, "/F"], { env }); } catch { /* not registered */ }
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
    await rm(join(stateHome(env), "runtime"), { recursive: true, force: true });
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
    await rm(join(stateHome(env), "runtime"), { recursive: true, force: true });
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
  const scriptPath = stableSyncdScriptPath(env);
  const exec = options.exec ?? defaultExec;
  const unsupported: ServiceStatus = {
    platform,
    supported: false,
    manager: "unsupported",
    label: MACOS_SERVICE_LABEL,
    installed: false,
    loaded: false,
    configPath: null,
    scriptPath,
    configuredScriptPath: null,
    configuredNodePath: null,
    nodePathExists: null,
    matchesCurrentBuild: false,
    detail: "unsupported_platform",
  };

  if (platform === "darwin") {
    const plist = macOsPlistPath(env);
    let installed = false;
    let configuredScriptPath: string | null = null;
    let configuredNodePath: string | null = null;
    try {
      const xml = await readFile(plist, "utf8");
      installed = true;
      configuredScriptPath = parseLaunchdScriptPath(xml);
      configuredNodePath = parseLaunchdProgramArguments(xml)[0] ?? null;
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
      configuredNodePath,
      nodePathExists: configuredNodePath ? existsSync(configuredNodePath) : null,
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
    let configuredNodePath: string | null = null;
    try {
      const output = exec("schtasks", ["/Query", "/TN", WINDOWS_TASK_NAME, "/V", "/FO", "CSV"], { env });
      installed = true;
      const record = windowsTaskRecord(output);
      loaded = (record[3] ?? "").toLowerCase() === "running";
      const toRun = record[8]?.trim() || null;
      if (toRun) {
        const quoted = [...toRun.matchAll(/"([^"]+)"/gu)].map(m => m[1]!);
        configuredNodePath = quoted[0] ?? null;
        configuredScriptPath = quoted.find(item => item.endsWith("syncd.js") || item.endsWith("syncd.ts")) ?? null;
      }
    } catch {
      installed = false;
    }
    const matchesCurrentBuild = Boolean(configuredScriptPath && resolve(configuredScriptPath) === resolve(scriptPath));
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
      configuredNodePath,
      nodePathExists: configuredNodePath ? existsSync(configuredNodePath) : null,
      matchesCurrentBuild,
      detail: installed ? (loaded ? "registered_and_running" : "registered_idle") : "not_registered",
    };
  }

  return unsupported;
}
