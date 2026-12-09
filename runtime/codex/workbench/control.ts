import { execFileSync, spawn } from "node:child_process";
import { lstat, readFile, readdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { readOwner, releaseOwnerLock, ownerAlive } from "../../workbench/owner-lock.ts";
import { loadBinding } from "../../workbench/binding.ts";
import { codexSyncPaths, digestId, disconnectRequested, ensurePrivateDir, mtimeMs, readJsonFile, removeFile, touchFile, writeJsonFile } from "./paths.ts";
import { readDaemonState, type DaemonState } from "./status.ts";

export interface SessionState {
  schemaVersion: 1;
  sessionId: string;
  hostPid: number;
  /** Process start time used to reject a reused PID. Optional for old private state. */
  hostStartedAt?: string | null;
  /** Full host command line used as an additional identity check. Optional for old state. */
  hostCommand?: string | null;
  hostVerified?: boolean;
  cwd: string;
  startedAt: number;
  lastSeen: number;
}

export interface HostInfo {
  pid: number;
  startedAt: string | null;
  command: string | null;
  verified: boolean;
}

export interface SessionInput {
  sessionId: string;
  hostPid: number;
  hostStartedAt?: string | null;
  hostCommand?: string | null;
  hostVerified?: boolean;
  cwd: string;
  now?: number;
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export function pidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

function sessionPath(root: string, sessionId: string, env: NodeJS.ProcessEnv): string {
  return join(codexSyncPaths(root, env).sessions, `${digestId(sessionId)}.json`);
}

function psValue(pid: number, field: "lstart" | "command"): string | null {
  try {
    const output = execFileSync("ps", ["-o", `${field}=`, "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3_000,
    }).trim();
    return output || null;
  } catch {
    return null;
  }
}

/** Stable identity for an OS process; detects PID reuse instead of trusting the number alone. */
export function processStartToken(pid: number): string | null {
  return psValue(pid, "lstart");
}

export function processCommand(pid: number): string | null {
  return psValue(pid, "command");
}

function processLine(pid: number): { pid: number; ppid: number; args: string } | null {
  try {
    const output = execFileSync("ps", ["-o", "pid=,ppid=,args=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3_000,
    }).trim();
    if (!output) return null;
    const match = output.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/u);
    return match ? { pid: Number(match[1]), ppid: Number(match[2]), args: match[3] } : null;
  } catch { return null; }
}

function looksLikeHost(args: string): boolean {
  return /codexcli|codex framework|chatgpt\.app\/contents\/macos\/chatgpt|(?:^|[\s/])codex(?:\s+app-server|\s|$)/iu.test(args) ||
    /(?:^|[\s/])chatgpt(?:\s|$)/iu.test(args);
}

/** Capture identity for an explicitly supplied PID (tests and host-provided ids). */
export function hostInfo(pid: number): HostInfo | null {
  if (!pidAlive(pid)) return null;
  const line = processLine(pid);
  const command = line?.args ?? processCommand(pid);
  return {
    pid,
    startedAt: processStartToken(pid),
    command,
    verified: command ? looksLikeHost(command) : false,
  };
}

/**
 * Find the closest long-lived Codex host in the Hook process tree.
 * Hooks are short-lived children; if no known host is found we return null
 * instead of registering the Hook process as a fake session host.
 */
export function detectHostInfo(startPid = process.ppid): HostInfo | null {
  let pid = startPid;
  const seen = new Set<number>();
  for (let depth = 0; depth < 16 && pid > 1 && !seen.has(pid); depth++) {
    seen.add(pid);
    const line = processLine(pid);
    if (!line) break;
    if (looksLikeHost(line.args)) {
      return {
        pid: line.pid,
        startedAt: processStartToken(line.pid),
        command: line.args,
        verified: true,
      };
    }
    pid = line.ppid;
  }
  return null;
}

/** Backward-compatible helper; prefer detectHostInfo for new code. */
export function detectHostPid(startPid = process.ppid): number {
  return detectHostInfo(startPid)?.pid ?? startPid;
}

function makeSession(input: SessionInput, now: number, prior?: SessionState | null): SessionState {
  return {
    schemaVersion: 1,
    sessionId: input.sessionId,
    hostPid: input.hostPid,
    hostStartedAt: input.hostStartedAt ?? prior?.hostStartedAt ?? null,
    hostCommand: input.hostCommand ?? prior?.hostCommand ?? null,
    hostVerified: input.hostVerified ?? prior?.hostVerified ?? false,
    cwd: input.cwd,
    startedAt: prior?.startedAt ?? now,
    lastSeen: now,
  };
}

/** Idempotent registration; re-registering the same real session updates its host facts and lastSeen. */
export async function registerSession(root: string, input: SessionInput, env: NodeJS.ProcessEnv = process.env): Promise<SessionState> {
  const now = input.now ?? Date.now();
  const file = sessionPath(root, input.sessionId, env);
  const prior = await readJsonFile<SessionState>(file).catch(() => null);
  const value = makeSession(input, now, prior);
  await writeJsonFile(file, value);
  return value;
}

/**
 * Upsert a session from any valid Hook. This repairs the "Codex started before
 * Workbench binding" case without requiring the user to restart Codex.
 */
export async function touchSession(root: string, input: SessionInput, env: NodeJS.ProcessEnv = process.env): Promise<SessionState> {
  return registerSession(root, input, env);
}

export async function unregisterSession(root: string, sessionId: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await removeFile(sessionPath(root, sessionId, env));
}

function hostStillMatches(value: SessionState): boolean {
  if (value.hostVerified !== true) return false;
  if (!pidAlive(value.hostPid)) return false;
  if (value.hostStartedAt) {
    const token = processStartToken(value.hostPid);
    if (!token || token !== value.hostStartedAt) return false;
  }
  if (value.hostCommand) {
    const command = processCommand(value.hostPid);
    if (!command || command !== value.hostCommand) return false;
  }
  return true;
}

export async function listSessions(root: string, env: NodeJS.ProcessEnv = process.env): Promise<SessionState[]> {
  const paths = codexSyncPaths(root, env);
  let names: string[];
  try { names = await readdir(paths.sessions); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const output: SessionState[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".json")) continue;
    const file = join(paths.sessions, name);
    try {
      const value = await readJsonFile<SessionState>(file);
      if (!value || value.schemaVersion !== 1 || typeof value.sessionId !== "string" ||
          !Number.isSafeInteger(value.hostPid) || typeof value.lastSeen !== "number") {
        await rm(file, { force: true });
        continue;
      }
      if (!hostStillMatches(value)) { await rm(file, { force: true }); continue; }
      output.push(value);
    } catch {
      // A partial/corrupt session file is not allowed to keep a daemon alive.
      await rm(file, { force: true }).catch(() => {});
    }
  }
  return output;
}

export async function touchActivity(root: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await touchFile(codexSyncPaths(root, env).activity);
}

export async function touchUrgent(root: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await touchFile(codexSyncPaths(root, env).urgent);
}

export async function activityMtime(root: string, env: NodeJS.ProcessEnv = process.env): Promise<number | null> {
  return mtimeMs(codexSyncPaths(root, env).activity);
}

export async function urgentMtime(root: string, env: NodeJS.ProcessEnv = process.env): Promise<number | null> {
  return mtimeMs(codexSyncPaths(root, env).urgent);
}

function pluginName(env: NodeJS.ProcessEnv): string {
  return env.VIBE_WORKBENCH_PLUGIN_NAME || "vibe-coding";
}

function pluginRoot(env: NodeJS.ProcessEnv): string | null {
  return env.VIBE_WORKBENCH_PLUGIN_ROOT || env.PLUGIN_ROOT || null;
}

/** Derive the marketplace from the installed cache path: plugins/cache/<marketplace>/<plugin>/<version>. */
export function pluginMarketplace(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.VIBE_WORKBENCH_MARKETPLACE) return env.VIBE_WORKBENCH_MARKETPLACE;
  const root = pluginRoot(env);
  if (!root) return null;
  const parts = root.split(/[\\/]+/u).filter(Boolean);
  const cache = parts.lastIndexOf("cache");
  return cache >= 0 && parts.length > cache + 2 ? parts[cache + 1] : null;
}

function stripTomlComment(line: string): string {
  let quote: "'" | '"' | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quote = null;
    } else if (quote === "'") {
      if (c === "'") quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function normalizeTable(header: string): string {
  return header.split(".").map(segment => {
    const value = segment.trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      return value.slice(1, -1);
    }
    return value;
  }).join(".");
}

/** Minimal, fail-closed TOML section reader for Codex's generated config. */
export function configPluginState(config: string, name: string, marketplace: string | null): "enabled" | "disabled" | "unknown" {
  let current: string | null = null;
  const sections = new Map<string, string | null>();
  for (const rawLine of config.split(/\r?\n/u)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    const header = line.match(/^\[([^\]]+)\]$/u);
    if (header) {
      current = normalizeTable(header[1]!);
      if (current.startsWith(`plugins.${name}@`)) sections.set(current, null);
      continue;
    }
    if (current?.startsWith(`plugins.${name}@`)) {
      const enabled = line.match(/^enabled\s*=\s*(true|false)\s*$/u);
      if (enabled) sections.set(current, enabled[1]!);
    }
  }
  if (sections.size === 0) return "disabled";
  const exact = marketplace ? sections.get(`plugins.${name}@${marketplace}`) : undefined;
  if (marketplace) {
    if (!sections.has(`plugins.${name}@${marketplace}`)) return "disabled";
    return exact === "true" ? "enabled" : exact === "false" ? "disabled" : "unknown";
  }
  if (sections.size !== 1) return "unknown";
  const value = [...sections.values()][0];
  return value === "true" ? "enabled" : value === "false" ? "disabled" : "unknown";
}

export interface PluginEnabledOptions {
  runPluginList?: (bin: string, args: string[], env: NodeJS.ProcessEnv) => string;
}

function officialPluginState(env: NodeJS.ProcessEnv, name: string, marketplace: string | null, options: PluginEnabledOptions): "enabled" | "disabled" | "unknown" {
  const bin = env.VIBE_WORKBENCH_CODEX_BIN || "codex";
  const args = ["plugin", "list", "--json", ...(marketplace ? ["--marketplace", marketplace] : [])];
  try {
    const raw = options.runPluginList
      ? options.runPluginList(bin, args, env)
      : execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000, env });
    const parsed = JSON.parse(raw) as { installed?: Array<Record<string, unknown>> };
    const entries = Array.isArray(parsed.installed) ? parsed.installed : [];
    const matches = entries.filter(entry => typeof entry.pluginId === "string" && entry.pluginId.startsWith(`${name}@`));
    const exact = marketplace ? matches.find(entry => entry.pluginId === `${name}@${marketplace}`) : matches[0];
    if (!exact) return "disabled";
    return exact.installed === true && exact.enabled === true ? "enabled" : "disabled";
  } catch {
    return "unknown";
  }
}

async function configPluginStateFromEnv(env: NodeJS.ProcessEnv): Promise<"enabled" | "disabled" | "unknown"> {
  const configHome = env.CODEX_HOME || join(homedir(), ".codex");
  let config: string;
  try { config = await readFile(join(configHome, "config.toml"), "utf8"); }
  catch { return "unknown"; }
  return configPluginState(config, pluginName(env), pluginMarketplace(env));
}

/**
 * Enabled only when the official Codex plugin list confirms it, or when a
 * readable config explicitly says enabled = true. Unknown/unreadable states
 * fail closed and stop continuous authorization.
 */
export async function pluginEnabled(env: NodeJS.ProcessEnv = process.env, options: PluginEnabledOptions = {}): Promise<boolean> {
  const root = pluginRoot(env);
  if (root) {
    try { await lstat(join(root, ".codex-plugin", "plugin.json")); }
    catch { return false; }
  }
  const name = pluginName(env);
  const marketplace = pluginMarketplace(env);
  const official = officialPluginState(env, name, marketplace, options);
  if (official !== "unknown") return official === "enabled";
  const config = await configPluginStateFromEnv(env);
  return config === "enabled";
}

export interface DaemonStartResult { started: boolean; pid: number | null; reason: "running" | "started" | "not_bound" | "disabled" | "disconnecting" | "disabled_by_test" }

async function readDaemonLock(path: string) {
  const owner = await readOwner(path);
  return owner ? { owner } : null;
}

function daemonProcessAlive(pid: number, startedAt?: string | null): boolean {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  return ownerAlive({ pid, pidStartedAt: startedAt ?? null, token: "check", startedAt: 0 });
}

async function removeDaemonLockIfOwned(path: string, token: string): Promise<boolean> {
  const owner = await readOwner(path);
  if (!owner || owner.token !== token || ownerAlive(owner)) return false;
  return releaseOwnerLock(path, token);
}

function daemonPath(): string {
  const source = fileURLToPath(import.meta.url);
  return source.endsWith(".ts") ? source.replace(/control\.ts$/u, "daemon.ts") : source.replace(/control\.js$/u, "daemon.js");
}

export async function startDaemon(root: string, options: { env?: NodeJS.ProcessEnv; daemonPath?: string; now?: number; runPluginList?: PluginEnabledOptions["runPluginList"] } = {}): Promise<DaemonStartResult> {
  const baseEnv = options.env ?? process.env;
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    VIBE_WORKBENCH_PLUGIN_ROOT: baseEnv.VIBE_WORKBENCH_PLUGIN_ROOT ?? baseEnv.PLUGIN_ROOT,
  };
  const realRoot = await realpath(root).catch(() => root);
  if (env.VIBE_WORKBENCH_DISABLE_DAEMON === "1") return { started: false, pid: null, reason: "disabled_by_test" };
  if (await disconnectRequested(realRoot, env)) return { started: false, pid: null, reason: "disconnecting" };
  if (!await loadBinding(realRoot, env)) return { started: false, pid: null, reason: "not_bound" };
  if (!await pluginEnabled(env, { runPluginList: options.runPluginList })) return { started: false, pid: null, reason: "disabled" };
  const paths = codexSyncPaths(realRoot, env);
  await ensurePrivateDir(paths.dir);

  const lock = await readDaemonLock(paths.daemonLock);
  if (lock && daemonProcessAlive(lock.owner.pid, lock.owner.pidStartedAt)) {
    return { started: false, pid: lock.owner.pid, reason: "running" };
  }
  const prior = await readDaemonState(realRoot, env);
  if (prior && daemonProcessAlive(prior.pid, prior.pidStartedAt)) {
    return { started: false, pid: prior.pid, reason: "running" };
  }

  const script = options.daemonPath ?? daemonPath();
  const args = script.endsWith(".ts")
    ? ["--experimental-strip-types", script, "--root", realRoot]
    : [script, "--root", realRoot];
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: "ignore",
    env: { ...env, VIBE_WORKBENCH_DAEMON: "1", VIBE_WORKBENCH_ROOT: realRoot },
  });
  child.unref();
  return { started: true, pid: child.pid ?? null, reason: "started" };
}

export interface StopDaemonOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  killTimeoutMs?: number;
  /** Brief window for a daemon that passed its start checks to publish a lock. */
  waitForStartMs?: number;
}

/** Returns true only when every live daemon process for this project is confirmed gone. */
export async function stopDaemon(root: string, options: StopDaemonOptions = {}): Promise<boolean> {
  const env = options.env ?? process.env;
  const realRoot = await realpath(root).catch(() => root);
  const paths = codexSyncPaths(realRoot, env);
  let state = await readDaemonState(realRoot, env);
  let lock = await readDaemonLock(paths.daemonLock);
  if (!state && !lock && (options.waitForStartMs ?? 0) > 0) {
    const waitDeadline = Date.now() + (options.waitForStartMs ?? 0);
    while (Date.now() < waitDeadline && !state && !lock) {
      await sleep(50);
      state = await readDaemonState(realRoot, env);
      lock = await readDaemonLock(paths.daemonLock);
    }
  }
  const identities: Array<{ pid: number; pidStartedAt: string | null; token: string }> = [];
  const add = (pid: number, startedAt: string | null | undefined, token: string): void => {
    if (!daemonProcessAlive(pid, startedAt)) return;
    if (identities.some(item => item.pid === pid && item.token === token)) return;
    identities.push({ pid, pidStartedAt: startedAt ?? null, token });
  };
  if (lock) add(lock.owner.pid, lock.owner.pidStartedAt, lock.owner.token);
  if (state) add(state.pid, state.pidStartedAt, state.token);

  if (identities.length === 0) {
    // A starting daemon may not have written daemon.json yet; never delete a
    // lock merely because the metadata file is absent or stale.
    if (state && !daemonProcessAlive(state.pid, state.pidStartedAt)) await removeFile(paths.daemon);
    if (lock && !daemonProcessAlive(lock.owner.pid, lock.owner.pidStartedAt)) {
      await removeDaemonLockIfOwned(paths.daemonLock, lock.owner.token);
    }
    return true;
  }

  const verifiedIdentity = (identity: { pid: number; pidStartedAt: string | null }): boolean => Boolean(identity.pidStartedAt && processStartToken(identity.pid) === identity.pidStartedAt);
  if (identities.some(item => !verifiedIdentity(item))) return false;
  for (const identity of identities) {
    try { if (verifiedIdentity(identity) && daemonProcessAlive(identity.pid, identity.pidStartedAt)) process.kill(identity.pid, "SIGTERM"); } catch { /* already gone or will be checked below */ }
  }
  const deadline = Date.now() + (options.timeoutMs ?? 5_000);
  while (Date.now() < deadline && identities.some(item => daemonProcessAlive(item.pid, item.pidStartedAt))) await sleep(100);
  const survivors = identities.filter(item => daemonProcessAlive(item.pid, item.pidStartedAt));
  if (survivors.length) {
    for (const identity of survivors) {
      try { if (verifiedIdentity(identity) && daemonProcessAlive(identity.pid, identity.pidStartedAt)) process.kill(identity.pid, "SIGKILL"); } catch { /* already gone */ }
    }
    const killDeadline = Date.now() + (options.killTimeoutMs ?? 2_000);
    while (Date.now() < killDeadline && survivors.some(item => daemonProcessAlive(item.pid, item.pidStartedAt))) await sleep(100);
  }
  if (identities.some(item => daemonProcessAlive(item.pid, item.pidStartedAt))) return false;

  const tokens = new Set(identities.map(item => item.token));
  const current = await readDaemonState(realRoot, env);
  if (!current || tokens.has(current.token)) await removeFile(paths.daemon);
  const currentLock = await readDaemonLock(paths.daemonLock);
  if (currentLock && tokens.has(currentLock.owner.token)) {
    await removeDaemonLockIfOwned(paths.daemonLock, currentLock.owner.token);
  }
  return true;
}

export async function daemonStatus(root: string, env: NodeJS.ProcessEnv = process.env): Promise<DaemonState | null> {
  return readDaemonState(await realpath(root).catch(() => root), env);
}
