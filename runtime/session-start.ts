import { existsSync, lstatSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { VibeCliError } from "./errors.ts";
import { locateMemoryRoot } from "./project.ts";

export interface SessionStartInput {
  cwd?: string;
  source?: string;
}

export interface SessionStartOptions {
  /** Home directory of the user; the search for a memory root never goes above it. */
  home?: string;
}

/** JSON with every non-ASCII character escaped, so a non-UTF-8 pipe can never corrupt the protocol. */
export function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-￿]/gu, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function inside(base: string, target: string): boolean {
  const rel = relative(resolve(base), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** The Vibe signature: a real `.vibe/` directory holding `progress.md`. Other tools also use a `.vibe` directory name. */
function ownsVibeMemory(candidate: string): boolean {
  try {
    const dir = lstatSync(resolve(candidate, ".vibe"));
    return dir.isDirectory() && !dir.isSymbolicLink() && lstatSync(resolve(candidate, ".vibe", "progress.md")).isFile();
  } catch {
    return false;
  }
}

function contextDir(env: NodeJS.ProcessEnv): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    ...(env.PLUGIN_ROOT ? [join(env.PLUGIN_ROOT, "context")] : []),
    ...(env.CLAUDE_PLUGIN_ROOT ? [join(env.CLAUDE_PLUGIN_ROOT, "context")] : []),
    resolve(here, "../context"),
    resolve(here, "../../context"),
  ];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "protocol.md"))) return candidate;
  }
  throw new Error("Vibe protocol files are missing from the plugin");
}

async function readProtocolText(name: string, env: NodeJS.ProcessEnv): Promise<string> {
  return readFile(join(contextDir(env), name), "utf8");
}

/**
 * Output of the SessionStart hook, or null when the hook must stay silent.
 *
 * Read-only: it reads the working directory and two plugin files, takes no lock,
 * writes nothing, starts no process and never decides permissions. It speaks only in
 * Vibe projects (a memory root with the Vibe signature); elsewhere the session is untouched.
 */
export async function sessionStart(
  input: SessionStartInput,
  env: NodeJS.ProcessEnv = process.env,
  options: SessionStartOptions = {},
): Promise<Record<string, unknown> | null> {
  // Codex dispatches subagents through a separate SubagentStart event, never SessionStart;
  // this hook is only wired for SessionStart, so a reviewer subagent never reaches here.
  const cwd = input.cwd;
  if (typeof cwd !== "string" || !cwd.trim() || !isAbsolute(cwd)) return null;

  const home = resolve(options.home ?? homedir());
  const searchBelowHome = inside(home, cwd);
  let location: Awaited<ReturnType<typeof locateMemoryRoot>>;
  try {
    location = await locateMemoryRoot(cwd, { isMemoryDirectory: ownsVibeMemory, ...(searchBelowHome ? { boundary: home } : {}) });
  } catch (error) {
    if (!(error instanceof VibeCliError)) throw error;
    if (error.code === "PROJECT_NOT_FOUND") return null;
    if (error.code === "MEMORY_ROOT_CONFLICT") {
      return { systemMessage: "Vibe：发现了互相冲突的 .vibe 记忆根，未注入协作约定。请先确认唯一的记忆根。" };
    }
    if (error.code === "UNSAFE_PATH") {
      return { systemMessage: "Vibe：.vibe 路径不是真实目录，未注入协作约定。请检查 .vibe 是否为符号链接。" };
    }
    throw error;
  }
  if (!location.memoryExists) return null;

  const root = location.memoryRoot;
  // Conservative injection scope (undetermined host-side dedup behavior): the protocol text is
  // only (re-)built on startup/clear/compact, never on resume/fork, so a possible lack of
  // additionalContext dedup cannot accumulate duplicate copies across a resumed or forked session.
  // Diagnostics below (conflict, outside-workspace warning) are small one-time notices, not
  // accumulating text, so they are unaffected by this gate.
  const skipProtocolText = input.source === "resume" || input.source === "fork";
  let hookSpecificOutput: { hookEventName: string; additionalContext: string } | undefined;
  if (!skipProtocolText) {
    let text = (await readProtocolText("protocol.md", env)).split("{ROOT}").join(root);
    if (input.source === "compact") text += `\n${await readProtocolText("compact-tail.md", env)}`;
    hookSpecificOutput = { hookEventName: "SessionStart", additionalContext: text };
  }

  const messages: string[] = [];
  if (input.source === "startup") messages.push(`Vibe · ${root}`);
  if (!inside(location.workspaceRoot, root)) {
    messages.push(`Vibe：记忆根 ${root} 不在会话工作目录内，写入 .vibe 可能需要授权。可从记忆根启动 Codex`);
  }
  if (!hookSpecificOutput && messages.length === 0) return null;
  return {
    ...(hookSpecificOutput ? { hookSpecificOutput } : {}),
    ...(messages.length > 0 ? { systemMessage: messages.join("\n") } : {}),
  };
}

/** Largest payload that is read; the real one is a few hundred bytes. */
const MAX_PAYLOAD_BYTES = 1_000_000;

/**
 * Read the hook payload from stdin. The host may write it after the process has
 * started, so the pipe is read asynchronously with a deadline well inside the
 * host's hook timeout. No payload in time means an empty payload, never an error.
 */
export async function readHookPayload(timeoutMs = 1_500): Promise<SessionStartInput> {
  const stdin = process.stdin;
  if (stdin.isTTY) return {};
  const chunks: Buffer[] = [];
  let bytes = 0;
  const read = (async () => {
    for await (const chunk of stdin) {
      bytes += chunk.length;
      chunks.push(chunk);
      if (bytes > MAX_PAYLOAD_BYTES) break;
    }
  })().catch(() => { /* a closed or absent stdin carries no payload */ });
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([read, new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); })]);
  clearTimeout(timer);
  stdin.destroy();
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as SessionStartInput : {};
  } catch {
    return {};
  }
}
