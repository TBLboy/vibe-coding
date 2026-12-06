import { constants, readFileSync, type Stats } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve, relative, isAbsolute, sep } from "node:path";

// A bounded locator, not a command runner or a secret scanner. Return only
// paths/line numbers; native read remains the actual content access path.
const PROTECTED_DIRS = new Set([".git", ".ssh", ".aws", ".gnupg", ".config", ".kube", ".docker", "secrets", "credentials"]);
const SKIP_DIRS = new Set([".opencode", "node_modules", ".venv", "venv", "__pycache__", ".cache", "dist", "build", "coverage"]);
const MAX_ENTRIES = 10000, MAX_FILE = 512 * 1024, MAX_BYTES = 24 * 1024 * 1024, MAX_MATCHES = 100, MAX_TEXT_FILES = 1000;
const protectedName = (name: string) => {
  const n = name.toLowerCase();
  return PROTECTED_DIRS.has(n) || n === ".env" || n.startsWith(".env.") ||
    [".npmrc", ".pypirc", ".netrc", ".git-credentials", "auth.json", "opencode.json", "opencode.jsonc", "credentials.json", "id_rsa", "id_ed25519", "id_dsa", "id_ecdsa"].includes(n) ||
    /^service-account.*\.json$/.test(n) || /\.(pem|key|p12|pfx|jks|kdbx)$/.test(n);
};
// Defense in depth for host read permission events, not a complete secret
// detector. Generated files may still be directly read if otherwise authorized.
export const isProtectedReviewResource = (path: string) => path.replaceAll("\\", "/").split("/").some(protectedName);
const blocked = (s: string) => protectedName(s) || SKIP_DIRS.has(s.toLowerCase()) || /\.(sqlite[23]?|db)$/i.test(s);
const safeSegment = (s: string) => s.length > 0 && s !== "." && s !== ".." && !/[\\:\x00-\x1f\x7f]/.test(s) && !/[. ]$/.test(s) && !blocked(s);
const inside = (root: string, path: string) => { const rel = relative(root, path); return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel); };

export async function searchReviewWorkspace(root: string, input: Record<string, unknown>, signal?: AbortSignal, artifacts: readonly string[] = [], authorize: (paths: string[]) => Promise<void> = async () => {}) {
  const { kind, query, scope = "." } = input;
  signal?.throwIfAborted();
  if (Object.keys(input).some(k => !["kind", "query", "scope", "path", "offset", "limit"].includes(k)) || (kind !== "files" && kind !== "text" && kind !== "artifacts" && kind !== "read") || (query !== undefined && (typeof query !== "string" || !query.trim() || query.length > 200 || /[\x00-\x1f\x7f]/.test(query))) || (kind !== "artifacts" && kind !== "read" && typeof query !== "string") || typeof scope !== "string" || scope.length > 512 || (scope !== "." && (isAbsolute(scope) || !scope.split("/").every(safeSegment)))) throw new Error("Expected artifacts/files/text/read, a literal query for files/text, and a safe project-relative scope");
  const needle = typeof query === "string" ? query : "";
  if (kind === "artifacts") {
    const safe = artifacts.filter(p => p.length <= 1024 && !isAbsolute(p) && p.split("/").every(safeSegment));
    const selected = safe.filter(p => (scope === "." || p === scope || p.startsWith(scope + "/")) && p.includes(needle));
    const paths = selected.slice(0, MAX_MATCHES);
    if (paths.length) await authorize(paths);
    signal?.throwIfAborted();
    return { kind, matches: paths.map(path => ({ path })), skipped: artifacts.length - safe.length, truncated: selected.length > MAX_MATCHES, note: "Runtime verification artifact inventory (explicit paths and observed Git changes when available); not a live diff or proof of complete coverage. Narrow scope/query if truncated." };
  }
  const canonical = await realpath(root);
  if (canonical !== root || (await lstat(root)).isSymbolicLink()) throw new Error("Unsafe workspace root");
  let start = root;
  if (scope !== ".") for (const segment of scope.split("/")) {
    start = resolve(start, segment);
    const info = await lstat(start);
    if (info.isSymbolicLink() || await realpath(start) !== start || !inside(root, start)) throw new Error("Unsafe search scope");
  }
  const matches: { path: string; line?: number }[] = [];
  const candidates: { path: string; name: string; stat: Stats }[] = [];
  let entries = 0, bytes = 0, skipped = 0, truncated = false;
  const capped = () => { signal?.throwIfAborted(); return entries >= MAX_ENTRIES || bytes >= MAX_BYTES || candidates.length >= MAX_TEXT_FILES || matches.length >= MAX_MATCHES; };
  async function walk(path: string): Promise<void> {
    if (capped()) { truncated = true; return; }
    entries++;
    let info;
    try { info = await lstat(path); if (info.isSymbolicLink() || await realpath(path) !== path || !inside(root, path)) { skipped++; return; } }
    catch { skipped++; return; }
    if (info.isDirectory()) {
      try {
        const dir = await opendir(path);
        for await (const item of dir) {
          if (capped()) { truncated = true; break; }
          if (!safeSegment(item.name) || item.isSymbolicLink()) { entries++; skipped++; continue; }
          await walk(resolve(path, item.name));
        }
      } catch { signal?.throwIfAborted(); skipped++; }
      return;
    }
    if (!info.isFile() || info.nlink !== 1) { skipped++; return; }
    const name = relative(root, path).split(sep).join("/");
    if (name.length > 1024) { skipped++; truncated = true; return; }
    if (kind === "files") { if (name.includes(needle)) matches.push({ path: name }); return; }
    if (info.size === 0) return;
    if (info.size > MAX_FILE || info.size > MAX_BYTES - bytes) { skipped++; if (info.size <= MAX_FILE) truncated = true; return; }
    bytes += info.size;
    candidates.push({ path, name, stat: info });
  }
  await walk(start);
  if (kind === "files" && matches.length) await authorize(matches.map(m => m.path));
  // Permission checks precede content reads, in bounded batches. A denial
  // aborts the call, rather than exposing even partial results for denied paths.
  for (let i = 0; i < candidates.length; i += 64) {
    signal?.throwIfAborted();
    const batch = candidates.slice(i, i + 64);
    await authorize(batch.map(c => c.name));
    for (const { path, name, stat: info } of batch) {
      if (matches.length >= MAX_MATCHES) { truncated = true; break; }
      signal?.throwIfAborted();
      try {
        if (await realpath(path) !== path) { skipped++; continue; }
        // No following final symlinks or blocking on substituted FIFOs; check
        // open identity before reading. Not an OS sandbox against hostile races.
        const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        try {
          const stat = await file.stat();
          if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== info.dev || stat.ino !== info.ino || stat.size !== info.size || await realpath(path) !== path) { skipped++; continue; }
          const buffer = Buffer.alloc(stat.size);
          let offset = 0;
          while (offset < buffer.length) { signal?.throwIfAborted(); const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset); if (!bytesRead) break; offset += bytesRead; }
          if (offset !== buffer.length || (await file.stat()).size !== stat.size || buffer.includes(0)) { skipped++; continue; }
          let text: string;
          try { text = new TextDecoder("utf-8", { fatal: true }).decode(buffer); } catch { skipped++; continue; }
          for (const [index, line] of text.split(/\r?\n/).entries()) {
            if (line.includes(needle)) { matches.push({ path: name, line: index + 1 }); if (matches.length >= MAX_MATCHES) { truncated = true; break; } }
          }
        } finally { await file.close(); }
      } catch { signal?.throwIfAborted(); skipped++; }
    }
    if (matches.length >= MAX_MATCHES) { truncated = true; break; }
  }
  signal?.throwIfAborted();
  return { kind, matches, scannedEntries: entries, skipped, truncated, note: "Literal search; protected, generated, linked, nonregular or unreadable entries may be omitted; text search also omits binary/oversized files. Read relevant files with native read. Absence is not proof of absence." };
}

export async function readReviewFile(root: string, path: string, offset = 0, limit = 2000, authorize: (paths: string[]) => Promise<void> = async () => {}) {
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 2000 || isAbsolute(path) || !path.split("/").every(safeSegment)) throw new Error("Expected a safe relative read path and bounded pagination");
  const file = resolve(root, path);
  if (!inside(root, file) || isProtectedReviewResource(path)) throw new Error("Read path is outside the authorized review scope");
  await authorize([path]);
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1 || await realpath(file) !== file) throw new Error("Read target is not a safe regular file");
  if (info.size > MAX_FILE) throw new Error("Read target exceeds the 512 KiB review limit");
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let bytes: Buffer;
  try { bytes = await handle.readFile(); } finally { await handle.close(); }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const lines = text.split(/\r?\n/);
  return { path, offset, limit, totalLines: lines.length, truncated: offset + limit < lines.length, nextOffset: offset + limit < lines.length ? offset + limit : undefined, lines: lines.slice(offset, offset + limit).map((line, index) => `${offset + index + 1}: ${line}`) };
}

export async function diffReviewWorkspace(root: string, paths: readonly string[], path: string | undefined, offset = 0, limit = 128 * 1024, authorize: (paths: string[]) => Promise<void> = async () => {}, targets: readonly string[] = []) {
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 128 * 1024) throw new Error("Expected bounded diff pagination");
  const target = path && targets.includes(path) ? path : path === undefined && targets.length === 1 ? targets[0] : undefined;
  if (target !== undefined && (isAbsolute(target) || !target.split("/").every(safeSegment))) throw new Error("Diff target is not a safe authorized repository");
  const fullTarget = target !== undefined;
  const selected = fullTarget ? paths.filter(item => item === target || item.startsWith(`${target}/`)) : path ? [path] : [...paths];
  if (!selected.length || selected.some(item => !paths.includes(item) || isAbsolute(item) || isProtectedReviewResource(item) || !item.split("/").every(safeSegment))) throw new Error("Diff path is not an authorized artifact");
  await authorize(selected);
  // A request must resolve to exactly one repository: its owning declared target, or the workspace root.
  const owners = fullTarget ? new Set([target]) : new Set(selected.map(item => targets.filter(target => item === target || item.startsWith(`${target}/`)).sort((a, b) => b.length - a.length)[0] ?? "."));
  if (owners.size !== 1) throw new Error("Diff selection must belong to one authorized repository target");
  const owner = [...owners][0];
  const repoRoot = owner === "." ? root : resolve(root, owner);
  const canonical = await realpath(repoRoot).catch(() => null);
  if (!canonical || canonical !== repoRoot) throw new Error("Unsafe diff root");
  const relativePaths = fullTarget ? [] : selected.map(item => owner === "." ? item : item.slice(owner.length + 1));
  const git = (args: string[]) => execFileSync("git", ["-C", canonical, ...args], { encoding: "utf8", timeout: 10000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  let toplevel: string;
  try { toplevel = git(["rev-parse", "--show-toplevel"]).trim(); } catch {
    return { kind: "diff", available: false, root: owner, text: "", offset, limit, truncated: false, note: "Diff unavailable: the selected repository is not a Git checkout; provide explicit before/after material as a declared dependency." };
  }
  if (await realpath(toplevel) !== canonical) throw new Error("Unsafe diff root");
  if (fullTarget) {
    const changed = [git(["diff", "--name-only", "--no-renames", "-z", "HEAD", "--"]), git(["ls-files", "--others", "--exclude-standard", "-z", "--"])].join("");
    const missing = changed.split("\0").filter(Boolean).map(item => `${owner}/${item}`).filter(item => !selected.includes(item));
    if (missing.length) throw new Error(`Authorized target inventory is incomplete: ${missing.join(", ")}`);
  }
  let text = "";
  try {
    text += git(["diff", "--no-ext-diff", "--no-textconv", "--unified=3", "--no-renames", "HEAD", "--", ...relativePaths]);
  } catch (error) {
    if (!(error && typeof error === "object" && "stdout" in error)) throw error;
    text += String((error as { stdout?: string }).stdout ?? "");
  }
  const untracked = git(["ls-files", "--others", "--exclude-standard", "-z", "--", ...relativePaths]).split("\0").filter(Boolean);
  for (const item of untracked) {
    const artifact = owner === "." ? item : `${owner}/${item}`;
    if (!selected.includes(artifact)) continue;
    const bytes = readFileSync(resolve(canonical, item));
    if (bytes.length > MAX_FILE) { text += `diff --git a/${artifact} b/${artifact}\n(untracked file omitted: ${bytes.length} bytes exceeds the 512 KiB review limit)\n`; continue; }
    let content: string;
    try { content = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { text += `diff --git a/${artifact} b/${artifact}\n(untracked binary file omitted)\n`; continue; }
    const lines = content.split(/\r?\n/);
    text += `diff --git a/${artifact} b/${artifact}\nnew file mode 100644\n--- /dev/null\n+++ b/${artifact}\n@@ -0,0 +1,${lines.length} @@\n` + lines.map(line => `+${line}`).join("\n") + "\n";
  }
  const buffer = Buffer.from(text, "utf8");
  const page = buffer.subarray(offset, offset + limit).toString("utf8");
  const next = offset + limit < buffer.length ? offset + limit : undefined;
  return { kind: "diff", available: true, root: owner, base: "HEAD", paths: selected, offset, limit, truncated: next !== undefined, text: page, ...(next !== undefined ? { nextOffset: next } : {}) };
}
