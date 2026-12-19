import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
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

/** Windows entry the task runs: a hidden launcher, so node never gets a console window. */
export function stableSyncdLauncherPath(env: NodeJS.ProcessEnv = process.env, identity: BuildIdentity = buildIdentity()): string {
  return join(stableRuntimeDir(env, identity), "vibe-syncd.vbs");
}

/** `wscript.exe` is a GUI process: launching node through it shows no console window. */
export function windowsWscriptPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.SystemRoot ?? env.WINDIR ?? "C:\\Windows", "System32", "wscript.exe");
}

/** The account the logon task runs as: `DOMAIN\user` of whoever installs the service. */
function windowsUserId(env: NodeJS.ProcessEnv): string {
  const user = env.USERNAME?.trim() || userInfo().username;
  const domain = env.USERDOMAIN?.trim();
  return domain ? `${domain}\\${user}` : user;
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

/** The node command a launcher or a legacy task entry runs. */
export function windowsNodeCommand(input: { nodePath: string; scriptPath: string; stateRoot: string }): string {
  return input.scriptPath.endsWith(".ts")
    ? `"${input.nodePath}" --experimental-strip-types "${input.scriptPath}" --state-root "${input.stateRoot}"`
    : `"${input.nodePath}" "${input.scriptPath}" --state-root "${input.stateRoot}"`;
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

export interface WindowsTaskXmlInput {
  taskName?: string;
  launcherPath: string;
  userId: string;
  /** Local time without an offset, as Task Scheduler writes StartBoundary. */
  startBoundary: string;
  env?: NodeJS.ProcessEnv;
}

/** `StartBoundary` is local time without an offset, as Task Scheduler writes it. */
function localTaskTime(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * The task definition `schtasks /Create /XML` registers. Beyond the launcher entry it
 * carries what the default `schtasks /Create` flags leave out: syncd keeps running on
 * battery and past the 72-hour default limit, a failed run is restarted, and a repeating
 * time trigger acts as a self-watchdog — IgnoreNew drops the repeat while the daemon
 * runs, and the next repeat starts it again after any stop. A logon trigger still starts
 * the daemon immediately on logon; repetition on that trigger alone schedules nothing.
 */
export function renderWindowsTaskXml(input: WindowsTaskXmlInput): string {
  const taskName = input.taskName ?? WINDOWS_TASK_NAME;
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    "  <RegistrationInfo>",
    `    <URI>\\${xmlEscape(taskName)}</URI>`,
    "  </RegistrationInfo>",
    "  <Principals>",
    '    <Principal id="Author">',
    `      <UserId>${xmlEscape(input.userId)}</UserId>`,
    "      <LogonType>InteractiveToken</LogonType>",
    "    </Principal>",
    "  </Principals>",
    "  <Settings>",
    "    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    "    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
    "    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
    "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "    <RestartOnFailure>",
    "      <Count>3</Count>",
    "      <Interval>PT1M</Interval>",
    "    </RestartOnFailure>",
    "  </Settings>",
    "  <Triggers>",
    "    <LogonTrigger />",
    "    <TimeTrigger>",
    `      <StartBoundary>${xmlEscape(input.startBoundary)}</StartBoundary>`,
    "      <Repetition>",
    "        <Interval>PT5M</Interval>",
    "        <StopAtDurationEnd>false</StopAtDurationEnd>",
    "      </Repetition>",
    "    </TimeTrigger>",
    "  </Triggers>",
    '  <Actions Context="Author">',
    "    <Exec>",
    `      <Command>"${xmlEscape(windowsWscriptPath(input.env))}"</Command>`,
    `      <Arguments>//B //NoLogo "${xmlEscape(input.launcherPath)}"</Arguments>`,
    "    </Exec>",
    "  </Actions>",
    "</Task>",
    "",
  ].join("\n");
}

export function buildWindowsSchtasksCreateArgs(input: {
  taskName?: string;
  xmlPath: string;
}): string[] {
  const taskName = input.taskName ?? WINDOWS_TASK_NAME;
  // No /F: an existing task is checked for ownership and deleted first, so the forced overwrite never touches a foreign task.
  return ["/Create", "/TN", taskName, "/XML", input.xmlPath];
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

function assertOwnedWindowsTask(exec: ExecRunner, env: NodeJS.ProcessEnv): void {
  let existing: string;
  try { existing = exec("schtasks", ["/Query", "/TN", WINDOWS_TASK_NAME, "/V", "/FO", "CSV"], { env }); }
  catch { return; }
  const toRun = windowsTaskToRun(existing);
  // Any runtime copy under this state root belongs to this installation, including one
  // left by an earlier version: an upgrade must replace its task, not refuse it.
  const runtimeRoot = join(stateHome(env), "runtime");
  if (!toRun || !toRun.toLowerCase().includes(runtimeRoot.toLowerCase())) {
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
    const launcherPath = stableSyncdLauncherPath(env);
    await mkdir(dirname(launcherPath), { recursive: true, mode: 0o700 });
    // UTF-16 LE with BOM keeps non-ASCII profile paths readable to Windows Script Host.
    await writeFile(launcherPath, Buffer.from("\ufeff" + renderWindowsLauncher({ nodePath, scriptPath, stateRoot }), "utf16le"), { mode: 0o600 });
    // Task Scheduler reads the definition as Unicode; the file only feeds this /Create /XML call.
    const taskXmlPath = join(dirname(launcherPath), "vibe-syncd-task.xml");
    const taskXml = renderWindowsTaskXml({ taskName: WINDOWS_TASK_NAME, launcherPath, userId: windowsUserId(env), startBoundary: localTaskTime(new Date(Date.now() - 60_000)), env });
    await writeFile(taskXmlPath, Buffer.from("\ufeff" + taskXml, "utf16le"), { mode: 0o600 });
    try {
      // The ownership check above passed, so the existing task is this installation's own and is replaced.
      try { exec("schtasks", ["/End", "/TN", WINDOWS_TASK_NAME], { env }); } catch { /* not running */ }
      try { exec("schtasks", ["/Delete", "/TN", WINDOWS_TASK_NAME, "/F"], { env }); } catch { /* not registered */ }
      exec("schtasks", buildWindowsSchtasksCreateArgs({ taskName: WINDOWS_TASK_NAME, xmlPath: taskXmlPath }), { env });
    } finally {
      await rm(taskXmlPath, { force: true });
    }
    try { exec("schtasks", ["/Run", "/TN", WINDOWS_TASK_NAME], { env }); } catch { /* will start on logon */ }
    return {
      ok: true,
      platform,
      manager: "schtasks",
      label: WINDOWS_TASK_NAME,
      configPath: null,
      scriptPath: launcherPath,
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
    launcherPath: null,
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
      launcherPath: null,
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
    let launcherPath: string | null = null;
    try {
      const output = exec("schtasks", ["/Query", "/TN", WINDOWS_TASK_NAME, "/V", "/FO", "CSV"], { env });
      installed = true;
      const record = windowsTaskRecord(output);
      loaded = windowsTaskRunning(record);
      const toRun = record[8]?.trim() || null;
      if (toRun) {
        const command = windowsTaskCommand(toRun);
        launcherPath = command.launcherPath;
        configuredScriptPath = command.launcherPath ?? command.scriptPath;
        configuredNodePath = command.nodePath ?? (command.launcherPath ? await launcherNodePath(command.launcherPath) : null);
      }
    } catch {
      installed = false;
    }
    const expectedLauncher = stableSyncdLauncherPath(env);
    const matchesCurrentBuild = Boolean(configuredScriptPath && (resolve(configuredScriptPath) === resolve(scriptPath) || resolve(configuredScriptPath) === resolve(expectedLauncher)));
    return {
      platform,
      supported: true,
      manager: "schtasks",
      label: WINDOWS_TASK_NAME,
      installed,
      loaded,
      configPath: null,
      scriptPath,
      launcherPath,
      configuredScriptPath,
      configuredNodePath,
      nodePathExists: configuredNodePath ? existsSync(configuredNodePath) : null,
      matchesCurrentBuild,
      detail: installed ? (loaded ? "registered_and_running" : "registered_idle") : "not_registered",
    };
  }

  return unsupported;
}
