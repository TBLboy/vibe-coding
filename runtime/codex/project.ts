import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { lstatSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parentDirectory, resolveMemoryRoot } from "../core/memory-root.ts";
import { validateSyncPath } from "../../shared/team-contracts/layout.ts";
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

function hasMemoryDirectory(candidate: string): boolean {
  try {
    const entry = lstatSync(resolve(candidate, ".vibe"));
    return entry.isDirectory() && !entry.isSymbolicLink();
  } catch {
    return false;
  }
}

function unsafeMemoryPathAtOrAbove(start: string): string | null {
  let current = start;
  for (;;) {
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

export async function inspectProject(workspaceRootInput: string): Promise<ProjectInspection> {
  const workspaceRoot = await canonicalPath(workspaceRootInput);
  const unsafeMemoryPath = unsafeMemoryPathAtOrAbove(workspaceRoot);
  if (unsafeMemoryPath) {
    throw new VibeCliError("UNSAFE_PATH", `.vibe/ must be a real directory and not a symbolic link: ${unsafeMemoryPath}`);
  }
  const gitRoot = git(workspaceRoot, ["rev-parse", "--show-toplevel"]);
  const commonDir = git(workspaceRoot, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const gitDir = git(workspaceRoot, ["rev-parse", "--path-format=absolute", "--git-dir"]);
  const isRepo = gitRoot !== null && commonDir !== null;
  const commonRoot = commonDir ? resolve(commonDir, "..") : null;
  const isWorktree = Boolean(gitDir && commonDir && gitDir !== commonDir);

  if (commonRoot) {
    const unsafeCommonMemoryPath = unsafeMemoryPathAtOrAbove(commonRoot);
    if (unsafeCommonMemoryPath) {
      throw new VibeCliError("UNSAFE_PATH", `.vibe/ must be a real directory and not a symbolic link: ${unsafeCommonMemoryPath}`);
    }
  }

  let memoryRoot = workspaceRoot;
  let memoryRootSource: ProjectInspection["memoryRootSource"] = "workspace";
  const nearest = resolveMemoryRoot(workspaceRoot, hasMemoryDirectory);
  if (commonRoot && hasMemoryDirectory(commonRoot) && hasMemoryDirectory(nearest) && await canonicalPath(nearest) !== await canonicalPath(commonRoot)) {
    throw new VibeCliError("MEMORY_ROOT_CONFLICT", "Workspace and Git common repository contain different .vibe roots; choose the authoritative project root explicitly");
  }
  if (commonRoot && hasMemoryDirectory(commonRoot)) {
    memoryRoot = commonRoot;
    memoryRootSource = "git-common-root";
  } else {
    memoryRoot = nearest;
    if (memoryRoot !== workspaceRoot) memoryRootSource = "ancestor";
  }
  memoryRoot = await canonicalPath(memoryRoot);

  const agentsPath = resolve(memoryRoot, "AGENTS.md");
  const agentsExists = await exists(agentsPath);
  if (agentsExists) await assertNoSymlinkComponents(agentsPath);
  const agentsText = agentsExists ? await readFile(agentsPath, "utf8") : "";

  return {
    workspaceRoot,
    memoryRoot,
    memoryExists: hasMemoryDirectory(memoryRoot),
    memoryRootSource,
    git: { isRepo, isWorktree, commonRoot },
    agentsMd: {
      path: agentsPath,
      exists: agentsExists,
      managementBlockPresent: agentsText.includes("VIBE-PROJECT-GENERAL:BEGIN"),
    },
    warnings: [],
  };
}

async function loadTemplate(type: string): Promise<Template> {
  const candidates = [
    fileURLToPath(new URL("./templates/engineering-dev.json", import.meta.url)),
    fileURLToPath(new URL("../../shared/team-contracts/templates/engineering-dev.json", import.meta.url)),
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
