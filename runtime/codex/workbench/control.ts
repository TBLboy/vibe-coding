import { execFileSync, spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { lstat, readFile, readdir, realpath, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { readOwner, releaseOwnerLock, ownerAlive } from "../../workbench/owner-lock.ts";
import { processInfo, processStartIdentity, type ProcessInfo } from "../../workbench/process-identity.ts";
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

export const processStartToken = processStartIdentity;

// Only used for validating pre-upgrade session records which saved argv.
export function processCommand(pid: number): string | null {
  if (process.platform === "win32") return processInfo(pid)?.executable ?? null;
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000, windowsHide: true,
    }).trim() || null;
  } catch { return null; }
}

function asHost(p: ProcessInfo): HostInfo | null {
  const name = p.executable.split(/[\\/]/u).pop()?.toLowerCase().replace(/\.exe$/u, "");
  return (name === "codex" || name === "chatgpt" || name === "codexcli") && p.startedAt
    ? { pid: p.pid, startedAt: p.startedAt, command: null, verified: true } : null;
}

export function hostInfo(pid: number): HostInfo | null {
  const p = processInfo(pid);
  return p ? asHost(p) : null;
}

/** Prefer the desktop ancestor over its replaceable app-server; a standalone CLI
 * has no desktop ancestor. Inspect executables, never words in shell arguments. */
export function detectHostInfo(startPid = process.ppid, inspect = processInfo): HostInfo | null {
  let pid = startPid;
  let candidate: HostInfo | null = null;
  const seen = new Set<number>();
  while (pid > 1 && seen.size < 32 && !seen.has(pid)) {
    seen.add(pid);
    const p = inspect(pid);
    if (!p) break;
    const host = asHost(p);
    if (host) {
      if (!candidate) candidate = host;
      if (/chatgpt(?:\.exe)?$/iu.test(p.executable) ||
          /codex\.app\/Contents\/MacOS\/Codex$/iu.test(p.executable) ||
          /(?:^|[\\/])Codex\.exe$/u.test(p.executable)) candidate = host;
    }
    pid = p.ppid;
  }
  return candidate;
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
    hostStartedAt: input.hostStartedAt ?? null,
    hostCommand: input.hostCommand ?? null,
    hostVerified: input.hostVerified === true,
    cwd: input.cwd,
    startedAt: prior?.startedAt ?? now,
    lastSeen: now,
  };
}

interface ProjectHost { pid: number; startedAt: string }

export async function rememberProjectHost(root: string, info: HostInfo, env: NodeJS.ProcessEnv): Promise<void> {
  if (!info.verified || !info.startedAt) return;
  const host: ProjectHost = { pid: info.pid, startedAt: info.startedAt };
  const file = join(codexSyncPaths(root, env).hosts, hostFileName(host));
  if (await lstat(file).then(() => true, (e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return false; throw e;
  })) return;
  await writeJsonFile(file, host);
}

function rememberHost(root: string, session: SessionState, env: NodeJS.ProcessEnv): Promise<void> {
  return rememberProjectHost(root, {
    pid: session.hostPid, startedAt: session.hostStartedAt ?? null, verified: session.hostVerified === true, command: null,
  }, env);
}

function hostFileName(h: ProjectHost): string {
  return `${h.pid}-${digestId(h.startedAt)}.json`;
}

/** Per-root, generation-specific records outlive SessionEnd, never the OS host.
 * A temporarily unreadable generation is not treated as a confirmed dead PID. */
export async function liveHostCount(root: string, env: NodeJS.ProcessEnv): Promise<number> {
  const dir = codexSyncPaths(root, env).hosts;
  let names: string[];
  try { names = await readdir(dir); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0; throw error; }
  let live = 0;
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = join(dir, name);
    const h = await readJsonFile<ProjectHost>(file).catch(() => null);
    if (h && Number.isSafeInteger(h.pid) && h.pid > 0 && typeof h.startedAt === "string" &&
        h.startedAt && hostFileName(h) === name && pidAlive(h.pid)) {
      const token = processStartToken(h.pid);
      if (token === null) continue;
      if (token === h.startedAt) { live++; continue; }
    }
    await removeFile(file);
  }
  return live;
}

/** One-time bootstrap for live sessions registered by the previous release. */
export async function restoreProjectHosts(root: string, env: NodeJS.ProcessEnv): Promise<void> {
  for (const session of await listSessions(root, env)) await rememberHost(root, session, env);
}

/** Idempotent registration; re-registering the same real session updates its host facts and lastSeen. */
export async function registerSession(root: string, input: SessionInput, env: NodeJS.ProcessEnv = process.env): Promise<SessionState> {
  const now = input.now ?? Date.now();
  const file = sessionPath(root, input.sessionId, env);
  const prior = await readJsonFile<SessionState>(file).catch(() => null);
  const value = makeSession(input, now, prior);
  await rememberHost(root, value, env);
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
  const file = sessionPath(root, sessionId, env);
  // The first hook after an upgrade may itself be SessionEnd.
  const old = await readJsonFile<SessionState>(file).catch(() => null);
  if (old?.sessionId === sessionId && old.hostStartedAt && hostStillMatches(old)) await rememberHost(root, old, env);
  await removeFile(file);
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

function derivedPluginRoot(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const parent = resolve(here, "../../../..");
  const sourcePlugin = join(parent, "codex-plugin");
  if (existsSync(join(sourcePlugin, ".codex-plugin", "plugin.json"))) return sourcePlugin;
  if (existsSync(join(parent, ".codex-plugin", "plugin.json"))) return parent;
  return null;
}

function pluginRoot(env: NodeJS.ProcessEnv): string | null {
  return env.VIBE_WORKBENCH_PLUGIN_ROOT || env.PLUGIN_ROOT || derivedPluginRoot();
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
  /** Prefer the local Codex config to avoid spawning a CLI on every worker tick. */
  preferConfig?: boolean;
}

function officialPluginState(env: NodeJS.ProcessEnv, name: string, marketplace: string | null, options: PluginEnabledOptions): "enabled" | "disabled" | "unknown" {
  const bin = env.VIBE_WORKBENCH_CODEX_BIN || "codex";
  const args = ["plugin", "list", "--json", ...(marketplace ? ["--marketplace", marketplace] : [])];
  try {
    const raw = options.runPluginList
      ? options.runPluginList(bin, args, env)
      : execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000, env, windowsHide: true });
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
  if (options.preferConfig) {
    const config = await configPluginStateFromEnv(env);
    if (config !== "unknown") return config === "enabled";
  }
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

/** Content-derived identity of the worker script; changes on every plugin build. */
export function workerFingerprint(script: string): string | null {
  try {
    const info = statSync(script);
    return digestId(`${info.size}:${Math.trunc(info.mtimeMs)}`);
  } catch {
    return null;
  }
}

/**
 * A live worker is kept only when it runs the installed build. Legacy workers
 * (no fingerprint yet) get a start grace window so a just-spawned worker is
 * never killed by a concurrent ensureWorker call.
 */
export function shouldReplaceWorker(input: {
  state: DaemonState | null;
  fingerprint: string | null;
  startedAt: number;
  now: number;
  graceMs?: number;
}): boolean {
  const { state, fingerprint, startedAt, now } = input;
  if (!fingerprint) return false;
  const running = state?.workerFingerprint ?? null;
  if (running === fingerprint) return false;
  if (!running) return now - startedAt >= (input.graceMs ?? 10_000);
  return true;
}

export interface DaemonStartOptions {
  env?: NodeJS.ProcessEnv;
  daemonPath?: string;
  now?: number;
  runPluginList?: PluginEnabledOptions["runPluginList"];
}

export async function startDaemon(root: string, options: DaemonStartOptions = {}): Promise<DaemonStartResult> {
  const baseEnv = options.env ?? process.env;
  const resolvedPluginRoot = pluginRoot(baseEnv);
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    VIBE_WORKBENCH_PLUGIN_ROOT: baseEnv.VIBE_WORKBENCH_PLUGIN_ROOT ?? resolvedPluginRoot ?? undefined,
  };
  const realRoot = await realpath(root).catch(() => root);
  if (env.VIBE_WORKBENCH_DISABLE_DAEMON === "1") return { started: false, pid: null, reason: "disabled_by_test" };
  if (await disconnectRequested(realRoot, env)) return { started: false, pid: null, reason: "disconnecting" };
  if (!await loadBinding(realRoot, env)) return { started: false, pid: null, reason: "not_bound" };

  const paths = codexSyncPaths(realRoot, env);
  await ensurePrivateDir(paths.dir);

  const script = options.daemonPath ?? daemonPath();
  const fingerprint = workerFingerprint(script);
  const now = options.now ?? Date.now();

  // Fast idempotent path: a live plugin worker already owns this project.
  // A worker left over from an older plugin build is replaced after the
  // version handshake fails; a healthy up-to-date worker is never touched.
  const lock = await readDaemonLock(paths.daemonLock);
  if (lock && daemonProcessAlive(lock.owner.pid, lock.owner.pidStartedAt)) {
    const state = await readDaemonState(realRoot, env);
    if (!shouldReplaceWorker({ state, fingerprint, startedAt: lock.owner.startedAt, now })) {
      return { started: false, pid: lock.owner.pid, reason: "running" };
    }
    if (!await stopDaemon(realRoot, { env })) {
      return { started: false, pid: lock.owner.pid, reason: "running" };
    }
  }
  const prior = await readDaemonState(realRoot, env);
  if (prior && daemonProcessAlive(prior.pid, prior.pidStartedAt)) {
    if (!shouldReplaceWorker({ state: prior, fingerprint, startedAt: prior.startedAt, now })) {
      return { started: false, pid: prior.pid, reason: "running" };
    }
    if (!await stopDaemon(realRoot, { env })) {
      return { started: false, pid: prior.pid, reason: "running" };
    }
  }

  if (!await pluginEnabled(env, { runPluginList: options.runPluginList })) {
    return { started: false, pid: null, reason: "disabled" };
  }

  const args = script.endsWith(".ts")
    ? ["--experimental-strip-types", script, "--root", realRoot]
    : [script, "--root", realRoot];
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...env,
      VIBE_WORKBENCH_DAEMON: "1",
      VIBE_WORKBENCH_ROOT: realRoot,
      ...(fingerprint ? { VIBE_WORKBENCH_WORKER_FINGERPRINT: fingerprint } : {}),
    },
  });
  child.unref();
  return { started: true, pid: child.pid ?? null, reason: "started" };
}

/** Plugin-owned idempotent lifecycle entry used by every Vibe CLI invocation. */
export async function ensureWorker(root: string, options: DaemonStartOptions = {}): Promise<DaemonStartResult> {
  return startDaemon(root, options);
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






