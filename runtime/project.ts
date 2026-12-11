import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { existsSync, lstatSync } from "node:fs";
import type { Dirent } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parentDirectory, resolveMemoryRoot } from "./core/memory-root.ts";
import { validateSyncPath } from "../shared/team-contracts/layout.ts";
import { VibeCliError } from "./errors.ts";
import {
  assertPublicAssetText,
  assertNoSymlinkComponents,
  assertSafeRelativePath,
  canonicalPath,
  createTextFile,
  exists,
  isWithin,
  jsonText,
  sha256,
} from "./paths.ts";

export interface ProjectInspection {
  workspaceRoot: string;
  memoryRoot: string;
  memoryExists: boolean;
  memoryRootSource: "workspace" | "ancestor" | "git-common-root";
  git: { isRepo: boolean; isWorktree: boolean; commonRoot: string | null };
  agentsMd: { path: string; exists: boolean; managementBlockPresent: boolean };
  warnings: string[];
}

interface TemplateFile { path: string; content: string }
interface Template { type: string; version: number; files: TemplateFile[] }

function git(root: string, args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      timeout: 10000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function hasDirectory(candidate: string): boolean {
  try {
    const entry = lstatSync(resolve(candidate));
    return entry.isDirectory() && !entry.isSymbolicLink();
  } catch {
    return false;
  }
}

function hasMemoryDirectory(candidate: string): boolean {
  return hasDirectory(resolve(candidate, ".vibe"));
}

/** The Vibe signature: a `.vibe/` directory holding `progress.md`. Other tools also use a `.vibe` directory name. */
function hasVibeSignature(candidate: string): boolean {
  return hasMemoryDirectory(candidate) && existsSync(resolve(candidate, ".vibe", "progress.md"));
}

function unsafeMemoryPathAtOrAbove(start: string, stop?: string): string | null {
  let current = start;
  for (;;) {
    // The stop directory's own entry is not inspected: the hook must stay silent above its search boundary.
    if (stop !== undefined && current === stop) return null;
    const candidate = resolve(current, ".vibe");
    try {
      const entry = lstatSync(candidate);
      if (!entry.isDirectory() || entry.isSymbolicLink()) return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return candidate;
    }
    const parent = parentDirectory(current);
    if (parent === current) return null;
    current = parent;
  }
}

export interface MemoryRootLocation {
  workspaceRoot: string;
  memoryRoot: string;
  memoryExists: boolean;
  memoryRootSource: "workspace" | "ancestor" | "git-common-root";
  commonRoot: string | null;
}

export interface LocateMemoryRootOptions {
  /** Predicate deciding whether a directory owns the memory root. Defaults to "has a `.vibe/` directory". */
  isMemoryDirectory?: (candidate: string) => boolean;
  /** A directory that is examined but above which the search never goes. */
  boundary?: string;
}

/**
 * The single memory-root resolver. CLI commands and the session hook all call it,
 * so they can never disagree about which `.vibe/` belongs to a working directory:
 * - a linked worktree shares the main worktree's `.vibe/`;
 * - otherwise the nearest ancestor that owns `.vibe/` is used;
 * - two different candidates (worktree copy versus ancestor) are a conflict, never a guess.
 * When nothing owns `.vibe/`, the start directory itself is the root of a fresh project.
 */
export async function locateMemoryRoot(workspaceRootInput: string, options: LocateMemoryRootOptions = {}): Promise<MemoryRootLocation> {
  const workspaceRoot = await canonicalPath(workspaceRootInput);
  const ownsMemory = options.isMemoryDirectory ?? hasMemoryDirectory;
  const unsafeMemoryPath = unsafeMemoryPathAtOrAbove(workspaceRoot, options.boundary);
  if (unsafeMemoryPath) {
    throw new VibeCliError("UNSAFE_PATH", `.vibe/ must be a real directory and not a symbolic link: ${unsafeMemoryPath}`);
  }
  const commonDir = git(workspaceRoot, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const gitDir = git(workspaceRoot, ["rev-parse", "--path-format=absolute", "--git-dir"]);
  const commonRoot = commonDir ? resolve(commonDir, "..") : null;
  if (commonRoot) {
    const unsafeCommonMemoryPath = unsafeMemoryPathAtOrAbove(commonRoot, options.boundary);
    if (unsafeCommonMemoryPath) {
      throw new VibeCliError("UNSAFE_PATH", `.vibe/ must be a real directory and not a symbolic link: ${unsafeCommonMemoryPath}`);
    }
  }

  const nearest = resolveMemoryRoot(workspaceRoot, ownsMemory, options.boundary);
  const nearestOwns = nearest !== workspaceRoot || ownsMemory(nearest);
  const commonOwns = Boolean(commonRoot && ownsMemory(commonRoot));
  if (commonOwns && nearestOwns && await canonicalPath(nearest) !== await canonicalPath(commonRoot!)) {
    throw new VibeCliError("MEMORY_ROOT_CONFLICT", "Workspace and Git common repository contain different .vibe roots; choose the authoritative project root explicitly");
  }

  let memoryRoot = nearest;
  let memoryRootSource: MemoryRootLocation["memoryRootSource"] = "workspace";
  if (commonOwns) {
    memoryRoot = commonRoot!;
    memoryRootSource = "git-common-root";
  } else if (nearestOwns && nearest !== workspaceRoot) {
    memoryRootSource = "ancestor";
  }
  const canonicalNearest = await canonicalPath(nearest);
  return {
    workspaceRoot,
    memoryRoot: commonOwns ? await canonicalPath(commonRoot!) : canonicalNearest,
    memoryExists: commonOwns || nearestOwns,
    memoryRootSource,
    commonRoot,
  };
}

export interface ProjectInspection extends MemoryRootLocation {
  git: { isRepo: boolean; isWorktree: boolean; commonRoot: string | null };
  agentsMd: { path: string; exists: boolean; managementBlockPresent: boolean };
  warnings: string[];
}

export async function inspectProject(workspaceRootInput: string): Promise<ProjectInspection> {
  const location = await locateMemoryRoot(workspaceRootInput);
  const isRepo = location.commonRoot !== null;
  const gitDir = isRepo ? git(location.workspaceRoot, ["rev-parse", "--path-format=absolute", "--git-dir"]) : null;
  const commonDir = isRepo ? git(location.workspaceRoot, ["rev-parse", "--path-format=absolute", "--git-common-dir"]) : null;

  const agentsPath = resolve(location.memoryRoot, "AGENTS.md");
  const agentsExists = await exists(agentsPath);
  if (agentsExists) await assertNoSymlinkComponents(agentsPath);
  const agentsText = agentsExists ? await readFile(agentsPath, "utf8") : "";

  return {
    ...location,
    git: { isRepo, isWorktree: Boolean(gitDir && commonDir && gitDir !== commonDir), commonRoot: location.commonRoot },
    agentsMd: {
      path: agentsPath,
      exists: agentsExists,
      managementBlockPresent: agentsText.includes("VIBE-PROJECT-GENERAL:BEGIN"),
    },
    warnings: [],
  };
}

export type RequirementsIndexIssueKind = "missing_row" | "orphan_row" | "broken_table" | "duplicate_id" | "missing_index";

export interface RequirementsIndexIssue {
  kind: RequirementsIndexIssueKind;
  /** Requirement id the issue is about, when it has one. */
  id?: string;
  detail: string;
}

export interface RequirementsIndexReport {
  memoryRoot: string;
  consistent: boolean;
  documents: string[];
  rows: string[];
  issues: RequirementsIndexIssue[];
}

const INDEX_ROW = /^\|(.*)\|\s*$/u;

/**
 * Check that `.vibe/requirements/README.md` and the requirement documents agree:
 * every document has exactly one index row, every row has a document, the table is
 * one contiguous block and no id appears twice.
 */
export function evaluateRequirementsIndex(indexMarkdown: string | null, documentIds: string[]): RequirementsIndexReport {
  const documents = [...documentIds].sort();
  const issues: RequirementsIndexIssue[] = [];
  const rows: string[] = [];
  if (indexMarkdown === null) {
    if (documents.length > 0) issues.push({ kind: "missing_index", detail: ".vibe/requirements/README.md is missing" });
    return { memoryRoot: "", consistent: issues.length === 0, documents, rows, issues };
  }
  const lines = indexMarkdown.split(/\r?\n/u);
  const tableLines = lines.flatMap((line, index) => (INDEX_ROW.test(line.trim()) ? [index + 1] : []));
  if (tableLines.length > 0) {
    for (let i = 1; i < tableLines.length; i++) {
      if (tableLines[i] !== tableLines[i - 1] + 1) {
        issues.push({ kind: "broken_table", detail: `Index table is split by non-table lines between lines ${tableLines[i - 1]} and ${tableLines[i]}` });
        break;
      }
    }
  }
  const dataLines = tableLines.slice(2);
  const seen = new Set<string>();
  for (const lineNumber of dataLines) {
    const cells = lines[lineNumber - 1]!.trim().slice(1, -1).split("|").map(cell => cell.trim());
    const id = cells[0] ?? "";
    if (!id) {
      issues.push({ kind: "broken_table", detail: `Index line ${lineNumber} has no ID cell` });
      continue;
    }
    rows.push(id);
    if (seen.has(id)) issues.push({ kind: "duplicate_id", id, detail: `Index has more than one row for ${id}` });
    seen.add(id);
  }
  for (const id of documents) {
    if (!seen.has(id)) issues.push({ kind: "missing_row", id, detail: `.vibe/requirements/${id}.md has no index row` });
  }
  for (const id of seen) {
    if (!documents.includes(id)) issues.push({ kind: "orphan_row", id, detail: `Index row ${id} has no .vibe/requirements/${id}.md` });
  }
  return { memoryRoot: "", consistent: issues.length === 0, documents, rows, issues };
}

/** Consistency of the requirements index; throws INDEX_INCONSISTENT when a problem is found. */
export async function checkRequirementsIndex(workspaceRootInput: string): Promise<RequirementsIndexReport> {
  const location = await locateMemoryRoot(workspaceRootInput);
  const dir = resolve(location.memoryRoot, ".vibe", "requirements");
  let indexMarkdown: string | null = null;
  try { indexMarkdown = await readFile(resolve(dir, "README.md"), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  let entries: Dirent[] = [];
  try { entries = await readdir(dir, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const documentIds = entries.filter(entry => entry.isFile() && entry.name.endsWith(".md") && entry.name !== "README.md").map(entry => entry.name.slice(0, -3));
  const report = evaluateRequirementsIndex(indexMarkdown, documentIds);
  if (!report.consistent) {
    throw new VibeCliError("INDEX_INCONSISTENT", "Requirements index is inconsistent", 2, {
      memoryRoot: location.memoryRoot,
      consistent: false,
      documents: report.documents,
      rows: report.rows,
      issues: report.issues,
    });
  }
  return { ...report, memoryRoot: location.memoryRoot };
}

async function loadTemplate(type: string): Promise<Template> {
  const candidates = [
    fileURLToPath(new URL("./templates/engineering-dev.json", import.meta.url)),
    fileURLToPath(new URL("../shared/team-contracts/templates/engineering-dev.json", import.meta.url)),
  ];
  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      const template = JSON.parse(await readFile(candidate, "utf8")) as Template;
      if (template.type !== type || !Number.isInteger(template.version) || !Array.isArray(template.files)) {
        throw new Error(`Invalid template: ${candidate}`);
      }
      return template;
    } catch (error) {
      lastError = error;
    }
  }
  throw new VibeCliError("HOST_UNAVAILABLE", `Bundled template is unavailable: ${type}`, 4, {
    cause: lastError instanceof Error ? lastError.message : String(lastError),
  });
}

function previewFromTemplate(template: Template, root: string): {
  files: Array<{ path: string; bytes: number; sha256: string; willCreate: boolean }>;
  previewToken: string;
} {
  const files = template.files.map((file) => {
    assertSafeRelativePath(file.path, "template file path");
    if (!validateSyncPath(file.path).ok) throw new VibeCliError("UNSAFE_PATH", `Template path is not a shared asset: ${file.path}`);
    const target = resolve(root, file.path);
    if (!isWithin(root, target)) throw new VibeCliError("UNSAFE_PATH", `Template path escapes root: ${file.path}`);
    if (typeof file.content !== "string") throw new VibeCliError("INVALID_INPUT", `Template content is missing: ${file.path}`);
    assertPublicAssetText(file.content, `Template file ${file.path}`);
    return { path: file.path, bytes: Buffer.byteLength(file.content, "utf8"), sha256: sha256(file.content), willCreate: true };
  });
  return {
    files,
    previewToken: sha256(jsonText({ root, type: template.type, version: template.version, files: template.files })),
  };
}

export async function prepareProjectInit(workspaceRootInput: string, templateType = "engineering-dev") {
  const inspection = await inspectProject(workspaceRootInput);
  if (inspection.memoryExists) {
    throw new VibeCliError("EXISTING_ASSET_CONFLICT", `A .vibe/ memory root already exists: ${inspection.memoryRoot}`);
  }
  if (inspection.agentsMd.exists) {
    throw new VibeCliError("EXISTING_ASSET_CONFLICT", `AGENTS.md already exists: ${inspection.agentsMd.path}`);
  }
  const template = await loadTemplate(templateType);
  const preview = previewFromTemplate(template, inspection.workspaceRoot);
  return {
    memoryRoot: inspection.workspaceRoot,
    template: { type: template.type, version: template.version },
    ...preview,
    conflicts: [],
    requiresUserApproval: true,
  };
}

export async function applyProjectInit(input: {
  workspaceRoot: string;
  previewToken: string;
  userApproved: boolean;
  template?: string;
}) {
  if (input.userApproved !== true) throw new VibeCliError("INVALID_INPUT", "userApproved=true is required");
  const template = await loadTemplate(input.template ?? "engineering-dev");
  const prepared = await prepareProjectInit(input.workspaceRoot, template.type);
  if (prepared.previewToken !== input.previewToken) {
    throw new VibeCliError("CONCURRENT_MODIFICATION", "Project initialization preview is stale", 3);
  }
  const created: string[] = [];
  try {
    for (const file of template.files) {
      assertSafeRelativePath(file.path, "template file path");
      await createTextFile(resolve(prepared.memoryRoot, file.path), file.content);
      created.push(file.path);
    }
  } catch (error) {
    throw new VibeCliError("EXISTING_ASSET_CONFLICT", "Project initialization did not complete", 2, {
      created,
      remaining: template.files.map((file) => file.path).filter((path) => !created.includes(path)),
      cause: error instanceof Error ? error.message : String(error),
    });
  }
  return { memoryRoot: prepared.memoryRoot, created, files: prepared.files, requiresUserApproval: false };
}
