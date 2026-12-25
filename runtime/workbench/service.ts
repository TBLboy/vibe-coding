import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIdentity, type BuildIdentity } from "../build-info.ts";
import { stateHome } from "./device-state.ts";
import { MACOS_SERVICE_LABEL, launchAgents, parseLaunchdProgramArguments, parseLaunchdScriptPath, queryJob } from "./launchd.ts";
import { changeMacService } from "./mac-service.ts";
export { MACOS_SERVICE_LABEL, macOsPlistPath, parseLaunchdLabel, parseLaunchdProgramArguments, parseLaunchdScriptPath, renderLaunchdPlist, type LaunchdPlistInput } from "./launchd.ts";
export const WINDOWS_TASK_NAME = "VibeCodingCodexSyncd";
export const WINDOWS_SERVICE_NAME = "VibeCodingCodexSyncd";

export type ExecRunner = (file: string, args: string[], options?: { env?: NodeJS.ProcessEnv }) => string;

export interface ServiceOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  nodePath?: string;
  scriptPath?: string;
  exec?: ExecRunner;
  uid?: number;
  /** Bound the wait for launchd transitions (also used by isolated tests). */
  timeoutMs?: number;
  /** Directory to copy to the stable location; defaults to the `dist/` that contains the running code. */
  distDir?: string | null;
  /** Test or source-checkout override for the packaged WinSW executable. */
  winSwPath?: string | null;
}

export interface ServiceStatus {
  platform: NodeJS.Platform;
  supported: boolean;
  manager: "launchd" | "scm" | "schtasks" | "unsupported";
  label: string;
  installed: boolean;
  loaded: boolean;
  watchdogLoaded?: boolean;
  inspectionFailed?: boolean;
  servicePid?: number | null;
  configPath: string | null;
  /** Entry the service would run for the current build: the stable copy of this version. */
  scriptPath: string;
  /** Windows only: the hidden launcher the task runs; null for the legacy direct node entry. */
  launcherPath: string | null;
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
  manager: "launchd" | "scm" | "schtasks" | "unsupported";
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

/** Windows entry the task runs: a hidden launcher, so node never gets a console window. */
export function stableSyncdLauncherPath(env: NodeJS.ProcessEnv = process.env, identity: BuildIdentity = buildIdentity()): string {
  return join(stableRuntimeDir(env, identity), "vibe-syncd.vbs");
}

/** The WinSW executable is copied to a version-neutral state directory so upgrades do not change SCM's binary path. */
export function windowsServiceDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(stateHome(env), "service");
}

export function windowsServiceExecutablePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(windowsServiceDir(env), `${WINDOWS_SERVICE_NAME}.exe`);
}

export function windowsServiceConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(windowsServiceDir(env), `${WINDOWS_SERVICE_NAME}.xml`);
}

export function packagedWindowsServiceWrapperPath(env: NodeJS.ProcessEnv = process.env, identity: BuildIdentity = buildIdentity()): string {
  return join(stableRuntimeDir(env, identity), "dist", "runtime", "workbench", `${WINDOWS_SERVICE_NAME}.exe`);
}

/** `wscript.exe` is a GUI process: launching node through it shows no console window. */
export function windowsWscriptPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.SystemRoot ?? env.WINDIR ?? "C:\\Windows", "System32", "wscript.exe");
}

/** Current user to scope the Windows logon task to. */
export function windowsTaskUserId(env: NodeJS.ProcessEnv = process.env): string {
  const username = env.USERNAME?.trim() || userInfo().username;
  const domain = env.USERDOMAIN?.trim();
  return domain ? `${domain}\\${username}` : username;
}

function inside(base: string, target: string): boolean {
  const rel = relative(resolve(base), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** The arguments passed to node by either the legacy launcher or the SCM service. */
export function windowsNodeArguments(input: { scriptPath: string; stateRoot: string }): string {
  return input.scriptPath.endsWith(".ts")
    ? `--experimental-strip-types "${input.scriptPath}" --state-root "${input.stateRoot}"`
    : `"${input.scriptPath}" --state-root "${input.stateRoot}"`;
}
/** The node command a launcher or a legacy task entry runs. */
export function windowsNodeCommand(input: { nodePath: string; scriptPath: string; stateRoot: string }): string {
  return `"${input.nodePath}" ${windowsNodeArguments(input)}`;
}

/**
 * The launcher the scheduled task runs. `wscript` starts the node command with a
 * hidden window and waits for it, so the task still reflects the daemon's life.
 */
export function renderWindowsLauncher(input: { nodePath: string; scriptPath: string; stateRoot: string }): string {
  const command = windowsNodeCommand(input).replaceAll('"', '""');
  return [
    "' Vibe Coding sync service launcher. Generated by workbench service-install; it starts vibe-syncd without a console window.",
    'Set shell = CreateObject("WScript.Shell")',
    'shell.Environment("Process")("VIBE_SYNCD_LAUNCHER") = "1"',
    `shell.Run "${command}", 0, True`,
    "",
  ].join("\r\n");
}

export interface WindowsServiceXmlInput {
  serviceName?: string;
  nodePath: string;
  scriptPath: string;
  stateRoot: string;
  workingDirectory?: string;
}

/** WinSW configuration for the SCM-managed daemon. The service account is explicit and has no password. */
export function renderWindowsServiceXml(input: WindowsServiceXmlInput): string {
  const serviceName = input.serviceName ?? WINDOWS_SERVICE_NAME;
  const workingDirectory = input.workingDirectory ?? input.stateRoot;
  const args = windowsNodeArguments({ scriptPath: input.scriptPath, stateRoot: input.stateRoot });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<service>',
    `  <id>${xmlEscape(serviceName)}</id>`,
    `  <name>Vibe Coding Codex Sync Service</name>`,
    `  <description>Vibe Coding Codex background workspace synchronization.</description>`,
    '  <startmode>Automatic</startmode>',
    '  <delayedAutoStart>true</delayedAutoStart>',
    '  <serviceaccount>',
    '    <username>LocalSystem</username>',
    '  </serviceaccount>',
    `  <workingdirectory>${xmlEscape(workingDirectory)}</workingdirectory>`,
    `  <executable>${xmlEscape(input.nodePath)}</executable>`,
    `  <arguments>${xmlEscape(args)}</arguments>`,
    '  <env name="VIBE_WORKBENCH_SYNCD_MANAGED" value="windows-scm"/>',
    '  <onfailure action="restart" delay="5 sec"/>',
    '  <resetfailure>1 day</resetfailure>',
    '  <stoptimeout>15 sec</stoptimeout>',
    '  <logpath>%BASE%\logs</logpath>',
    '  <log mode="roll"/>',
    '</service>',
    '',
  ].join("\r\n");
}

function parseWindowsServiceXml(xml: string): { nodePath: string | null; scriptPath: string | null } {
  const decode = (value: string): string => value
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
  const value = (tag: string): string | null => {
    const match = xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`, "u"));
    return match ? decode(match[1]!) : null;
  };
  const nodePath = value("executable");
  const args = value("arguments") ?? "";
  const quoted = [...args.matchAll(/"([^"]+\.(?:js|ts))"/gu)].map(item => item[1]!);
  const scriptPath = quoted.find(item => item.endsWith("syncd.js") || item.endsWith("syncd.ts")) ?? null;
  return { nodePath, scriptPath };
}

function windowsScPath(env: NodeJS.ProcessEnv): string {
  return join(env.SystemRoot ?? env.WINDIR ?? "C:\\Windows", "System32", "sc.exe");
}

function windowsServiceRunning(output: string): boolean {
  return /STATE\s*:\s*\d+\s+RUNNING/iu.test(output);
}

function windowsServiceBinaryPath(output: string): string | null {
  const raw = output.match(/BINARY_PATH_NAME\s*:\s*(.+)/iu)?.[1]?.trim();
  if (!raw) return null;
  return raw.match(/^"([^"]+)"/u)?.[1] ?? raw.split(/\s+/u, 1)[0] ?? null;
}

export interface WindowsTaskXmlInput {
  taskName?: string;
  launcherPath: string;
  userId: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * A least-privilege logon task owned by the current user. `schtasks /SC ONLOGON`
 * requires elevation on Windows for a standard user; XML registration does not.
 */
export function renderWindowsTaskXml(input: WindowsTaskXmlInput): string {
  const taskName = input.taskName ?? WINDOWS_TASK_NAME;
  const wscript = windowsWscriptPath(input.env);
  const args = `//B //NoLogo "${input.launcherPath}"`;
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    `    <Description>${xmlEscape(`Vibe Coding Codex sync service (${taskName})`)}</Description>`,
    '  </RegistrationInfo>',
    '  <Triggers>',
    '    <LogonTrigger>',
    `      <UserId>${xmlEscape(input.userId)}</UserId>`,
    '    </LogonTrigger>',
    '  </Triggers>',
    '  <Principals>',
    '    <Principal id="Author">',
    `      <UserId>${xmlEscape(input.userId)}</UserId>`,
    '      <LogonType>InteractiveToken</LogonType>',
    '      <RunLevel>LeastPrivilege</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <Enabled>true</Enabled>',
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '  </Settings>',
    '  <Actions Context="Author">',
    '    <Exec>',
    `      <Command>${xmlEscape(wscript)}</Command>`,
    `      <Arguments>${xmlEscape(args)}</Arguments>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    '',
  ].join("\r\n");
}

export function buildWindowsSchtasksCreateArgs(input: {
  taskName?: string;
  taskXmlPath: string;
}): string[] {
  const taskName = input.taskName ?? WINDOWS_TASK_NAME;
  // No /F: an existing task is checked for ownership and deleted first, so the forced overwrite never touches a foreign task.
  return ["/Create", "/TN", taskName, "/XML", input.taskXmlPath];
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
 * The column order does not depend on the UI language; "Task To Run" is the
 * ninth column. The status text and the quoting of the command do vary by
 * Windows build and language, so neither is used: the running state is the
 * numeric SCHED_S_TASK_RUNNING result, and the command is matched with or
 * without quotes.
 */
const WINDOWS_TASK_RUNNING_RESULT = 267009; // SCHED_S_TASK_RUNNING (0x41301)

function windowsTaskRecord(output: string): string[] {
  const lines = output.split(/\r?\n/u).filter(line => line.trim().length > 0);
  return lines.length > 1 ? csvRecord(lines[1]!) : [];
}

function windowsTaskToRun(output: string): string | null {
  return windowsTaskRecord(output)[8]?.trim() || null;
}

function windowsTaskRunning(record: string[]): boolean {
  return Number.parseInt((record[6] ?? "").trim(), 10) === WINDOWS_TASK_RUNNING_RESULT;
}

/** Interpreter and entry of a task command; `schtasks` returns the command with or without quotes. */
function windowsTaskCommand(toRun: string): { nodePath: string | null; scriptPath: string | null; launcherPath: string | null } {
  // Our launcher form is `<wscript> //B //NoLogo "<launcher>"`; the quote-free output keeps `//NoLogo` as the anchor.
  const launcher = toRun.match(/\/\/NoLogo\s+"?([^"\r\n]+?\.vbs)"?(?:\s|$)/iu) ?? toRun.match(/"([^"]+\.vbs)"/iu);
  if (launcher) return { nodePath: null, scriptPath: null, launcherPath: launcher[1]!.trim() };
  const matched = toRun.match(/^"?(.*?node(?:\.exe)?)"?\s+"?(.+?syncd\.(?:js|ts))"?(?:\s|$)/iu);
  if (matched) return { nodePath: matched[1]!.trim() || null, scriptPath: matched[2]!.trim(), launcherPath: null };
  const quoted = [...toRun.matchAll(/"([^"]+)"/gu)].map(item => item[1]!);
  return {
    nodePath: quoted[0] ?? null,
    scriptPath: quoted.find(item => item.endsWith("syncd.js") || item.endsWith("syncd.ts")) ?? null,
    launcherPath: null,
  };
}

/** The node path written into the generated launcher, so doctor still checks the interpreter. */
async function launcherNodePath(launcherPath: string): Promise<string | null> {
  try {
    const text = (await readFile(launcherPath, "utf16le")).replace(/^\uFEFF/u, "");
    const run = text.match(/shell\.Run "(.*)", 0, True/iu);
    if (!run) return null;
    return run[1]!.replaceAll('""', '"').match(/^"([^"]+)"/u)?.[1] ?? null;
  } catch {
    return null;
  }
}

function windowsTaskOwnership(exec: ExecRunner, env: NodeJS.ProcessEnv): "absent" | "owned" | "foreign" {
  let existing: string;
  try { existing = exec("schtasks", ["/Query", "/TN", WINDOWS_TASK_NAME, "/V", "/FO", "CSV"], { env }); }
  catch { return "absent"; }
  const toRun = windowsTaskToRun(existing);
  if (!toRun) return "foreign";
  const command = windowsTaskCommand(toRun);
  const entry = command.launcherPath ?? command.scriptPath;
  return entry && inside(join(stateHome(env), "runtime"), entry) ? "owned" : "foreign";
}

function hasOwnedWindowsTask(exec: ExecRunner, env: NodeJS.ProcessEnv): boolean {
  return windowsTaskOwnership(exec, env) === "owned";
}

function assertOwnedWindowsTask(exec: ExecRunner, env: NodeJS.ProcessEnv): void {
  const ownership = windowsTaskOwnership(exec, env);
  if (ownership === "foreign") throw new Error(`Scheduled task ${WINDOWS_TASK_NAME} belongs to another installation and was left untouched; remove it yourself before installing this service`);
}

function windowsServiceOwnership(exec: ExecRunner, env: NodeJS.ProcessEnv): "absent" | "owned" | "foreign" {
  let output: string;
  try { output = exec(windowsScPath(env), ["qc", WINDOWS_SERVICE_NAME], { env }); }
  catch { return "absent"; }
  const binary = windowsServiceBinaryPath(output);
  if (!binary) return "absent";
  return inside(windowsServiceDir(env), binary) || inside(join(stateHome(env), "runtime"), binary) ? "owned" : "foreign";
}

function hasWindowsService(exec: ExecRunner, env: NodeJS.ProcessEnv): boolean {
  return windowsServiceOwnership(exec, env) !== "absent";
}

function assertOwnedWindowsService(exec: ExecRunner, env: NodeJS.ProcessEnv): void {
  if (windowsServiceOwnership(exec, env) === "foreign") throw new Error(`Windows service ${WINDOWS_SERVICE_NAME} belongs to another installation and was left untouched; remove it yourself before installing this service`);
}

export async function installSyncService(options: ServiceOptions = {}): Promise<ServiceActionResult> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const nodePath = options.nodePath ?? process.execPath;
  const exec = options.exec ?? defaultExec;
  const stateRoot = stateHome(env);

  // Refuse before touching anything: a service definition that belongs to another
  // installation must not be overwritten, unloaded or preceded by a runtime copy.
  if (platform === "darwin") {
    return changeMacService("install", { ...options, env, exec, nodePath, scriptPath: options.scriptPath ?? resolveSyncdScriptPath(env) }, stableSyncdScriptPath(env));
  }
  if (platform === "win32") {
    assertOwnedWindowsService(exec, env);
    assertOwnedWindowsTask(exec, env);
  }

  const scriptPath = await installStableCopy(options.scriptPath ?? resolveSyncdScriptPath(env), env, options.distDir);

  if (platform === "win32") {
    const serviceDir = windowsServiceDir(env);
    const serviceExecutable = windowsServiceExecutablePath(env);
    const serviceConfig = windowsServiceConfigPath(env);
    const wrapperSource = options.winSwPath ?? packagedWindowsServiceWrapperPath(env);
    const legacyTaskExists = hasOwnedWindowsTask(exec, env);
    const serviceExists = hasWindowsService(exec, env);
    const launcherPath = stableSyncdLauncherPath(env);
    await mkdir(serviceDir, { recursive: true, mode: 0o700 });
    // WinSW is the installed service binary and is locked while the service exists.
    // Remove the old SCM registration before replacing the wrapper, while keeping the
    // legacy task alive as the rollback path until the new service starts.
    if (serviceExists) {
      try { exec(serviceExecutable, ["stop", serviceConfig, "--no-elevate"], { env }); } catch { /* already stopped */ }
      try { exec(serviceExecutable, ["uninstall", serviceConfig, "--no-elevate"], { env }); } catch { /* already removed */ }
    }
    if (wrapperSource && existsSync(wrapperSource)) await cp(wrapperSource, serviceExecutable);
    else if (!existsSync(serviceExecutable)) throw new Error(`WinSW wrapper is missing: ${wrapperSource ?? "unknown"}`);
    const xml = renderWindowsServiceXml({ serviceName: WINDOWS_SERVICE_NAME, nodePath, scriptPath, stateRoot });
    await writeFile(serviceConfig, xml, { encoding: "utf8", mode: 0o600 });

    if (legacyTaskExists) {
      try { exec("schtasks", ["/End", "/TN", WINDOWS_TASK_NAME], { env }); } catch { /* already stopped */ }
    }
    try {
      exec(serviceExecutable, ["install", serviceConfig, "--no-elevate"], { env });
      exec(serviceExecutable, ["start", serviceConfig, "--no-elevate"], { env });
    } catch (error) {
      if (legacyTaskExists) {
        try { exec("schtasks", ["/Run", "/TN", WINDOWS_TASK_NAME], { env }); } catch { /* report original failure */ }
      }
      throw error;
    }
    // The SCM service is started successfully before the legacy logon task is removed.
    if (legacyTaskExists) {
      try { exec("schtasks", ["/Delete", "/TN", WINDOWS_TASK_NAME, "/F"], { env }); } catch { /* migration cleanup is best effort */ }
    }
    return {
      ok: true,
      platform,
      manager: "scm",
      label: WINDOWS_SERVICE_NAME,
      configPath: serviceConfig,
      scriptPath,
      action: "installed",
      detail: `Registered and started ${WINDOWS_SERVICE_NAME} via Windows Service Control Manager`,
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
    return changeMacService("uninstall", { ...options, env, exec, nodePath: process.execPath, scriptPath }, stableSyncdScriptPath(env));
  }

  if (platform === "win32") {
    assertOwnedWindowsService(exec, env);
    assertOwnedWindowsTask(exec, env);
    const serviceExecutable = windowsServiceExecutablePath(env);
    const serviceConfig = windowsServiceConfigPath(env);
    if (existsSync(serviceExecutable)) {
      try { exec(serviceExecutable, ["stop", serviceConfig, "--no-elevate"], { env }); } catch { /* already stopped */ }
      try { exec(serviceExecutable, ["uninstall", serviceConfig, "--no-elevate"], { env }); } catch { /* already removed */ }
    }
    try { exec("schtasks", ["/End", "/TN", WINDOWS_TASK_NAME], { env }); } catch { /* not running */ }
    try { exec("schtasks", ["/Delete", "/TN", WINDOWS_TASK_NAME, "/F"], { env }); } catch { /* not registered */ }
    await rm(windowsServiceDir(env), { recursive: true, force: true });
    await rm(join(stateHome(env), "runtime"), { recursive: true, force: true });
    return {
      ok: true,
      platform,
      manager: "scm",
      label: WINDOWS_SERVICE_NAME,
      configPath: serviceConfig,
      scriptPath,
      action: "uninstalled",
      detail: `Stopped and removed ${WINDOWS_SERVICE_NAME} and legacy ${WINDOWS_TASK_NAME} (preserved sync-registry and .vibe files)`,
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
    launcherPath: null,
    configuredScriptPath: null,
    configuredNodePath: null,
    nodePathExists: null,
    matchesCurrentBuild: false,
    detail: "unsupported_platform",
  };

  if (platform === "darwin") {
    const [main, watchdog] = launchAgents(env, options.uid);
    const plist = main.path;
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
    const [current, watch] = await Promise.all([main, watchdog].map(agent => queryJob(agent, exec, env).catch(() => undefined)));
    const inspectionFailed = current === undefined || watch === undefined;
    const loaded = Boolean(current);
    const matchesCurrentBuild = Boolean(configuredScriptPath && resolve(configuredScriptPath) === resolve(scriptPath));
    return {
      platform,
      supported: true,
      manager: "launchd",
      label: main.label,
      watchdogLoaded: Boolean(watch),
      inspectionFailed,
      servicePid: current?.pid ?? null,
      installed,
      loaded,
      configPath: plist,
      scriptPath,
      launcherPath: null,
      configuredScriptPath,
      configuredNodePath,
      nodePathExists: configuredNodePath ? existsSync(configuredNodePath) : null,
      matchesCurrentBuild,
      detail: inspectionFailed ? "launchd_inspection_failed" : installed
        ? (loaded ? (matchesCurrentBuild ? "registered_and_loaded" : "loaded_stale_entry") : "registered_not_loaded")
        : "not_registered",
    };
  }

  if (platform === "win32") {
    const serviceConfig = windowsServiceConfigPath(env);
    const serviceExecutable = windowsServiceExecutablePath(env);
    let installed = false;
    let loaded = false;
    let configuredScriptPath: string | null = null;
    let configuredNodePath: string | null = null;
    let launcherPath: string | null = null;
    try {
      const qc = exec(windowsScPath(env), ["qc", WINDOWS_SERVICE_NAME], { env });
      installed = true;
      const binary = windowsServiceBinaryPath(qc);
      launcherPath = binary ? windowsServiceExecutablePath(env) : serviceExecutable;
      const xml = await readFile(serviceConfig, "utf8");
      const parsed = parseWindowsServiceXml(xml);
      configuredScriptPath = parsed.scriptPath;
      configuredNodePath = parsed.nodePath;
      loaded = windowsServiceRunning(exec(windowsScPath(env), ["query", WINDOWS_SERVICE_NAME], { env }));
    } catch {
      installed = false;
    }
    if (!installed) {
      // Read old installations during migration so doctor can explain the upgrade path.
      try {
        const output = exec("schtasks", ["/Query", "/TN", WINDOWS_TASK_NAME, "/V", "/FO", "CSV"], { env });
        const record = windowsTaskRecord(output);
        const toRun = record[8]?.trim() || null;
        const command = toRun ? windowsTaskCommand(toRun) : { launcherPath: null, scriptPath: null, nodePath: null };
        launcherPath = command.launcherPath;
        configuredScriptPath = command.launcherPath ?? command.scriptPath;
        configuredNodePath = command.nodePath ?? (command.launcherPath ? await launcherNodePath(command.launcherPath) : null);
        loaded = windowsTaskRunning(record);
        const expectedLauncher = stableSyncdLauncherPath(env);
        const matchesCurrentBuild = Boolean(configuredScriptPath && (resolve(configuredScriptPath) === resolve(scriptPath) || resolve(configuredScriptPath) === resolve(expectedLauncher)));
        return {
          platform, supported: true, manager: "schtasks", label: WINDOWS_TASK_NAME, installed: true, loaded,
          configPath: null, scriptPath, launcherPath, configuredScriptPath, configuredNodePath,
          nodePathExists: configuredNodePath ? existsSync(configuredNodePath) : null, matchesCurrentBuild,
          detail: loaded ? "registered_and_running" : "registered_idle",
        };
      } catch { /* no legacy task */ }
    }
    const matchesCurrentBuild = Boolean(configuredScriptPath && resolve(configuredScriptPath) === resolve(scriptPath));
    return {
      platform,
      supported: true,
      manager: "scm",
      label: WINDOWS_SERVICE_NAME,
      installed,
      loaded,
      configPath: installed ? serviceConfig : null,
      scriptPath,
      launcherPath,
      configuredScriptPath,
      configuredNodePath,
      nodePathExists: configuredNodePath ? existsSync(configuredNodePath) : null,
      matchesCurrentBuild,
      detail: installed ? (loaded ? "registered_and_running" : "registered_stopped") : "not_registered",
    };
  }

  return unsupported;
}
