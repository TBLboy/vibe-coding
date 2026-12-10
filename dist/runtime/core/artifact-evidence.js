import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
/** Explicit file scope. Missing files are represented for deletions; symlinks and directories fail closed. */
export async function fingerprintArtifacts(root, paths, scope, memoryRoot) {
    const canonical = await realpath(root);
    const canonicalMemoryRoot = memoryRoot ? await realpath(memoryRoot) : canonical;
    if (!Array.isArray(paths) || (!paths.length && scope?.kind === "files") || paths.some(p => typeof p !== "string" || !p.trim() || isAbsolute(p) || p.includes("\\") || p.split("/").some(s => !s || s === "." || s === ".." || s === ".git"))) {
        throw new Error("Verification requires explicit, safe relative artifact file paths");
    }
    // Include changed tracked and nonignored untracked files in a Git workspace.
    // The explicit paths also cover unchanged dependencies and ignored artifacts.
    let gitRoot;
    const git = (args) => execFileSync("git", ["-C", canonical, ...args], { encoding: "utf8", timeout: 10000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    try {
        gitRoot = git(["rev-parse", "--show-toplevel"]).trim();
    }
    catch { /* non-Git workspace: explicit scope only */ }
    const all = new Set(paths);
    const hash = createHash("sha256");
    hash.update(JSON.stringify(["scope", scope ?? { kind: "files" }]));
    if (!scope && gitRoot && await realpath(gitRoot) === canonical) {
        let head;
        try {
            head = git(["rev-parse", "--verify", "HEAD"]).trim();
        }
        catch {
            head = "unborn";
        }
        hash.update(JSON.stringify(["HEAD", head]));
        const changed = [head === "unborn" ? git(["ls-files", "-z"]) : git(["diff", "--name-only", "--no-renames", "-z", "HEAD", "--"]), git(["ls-files", "--others", "--exclude-standard", "-z"])].join("");
        for (const path of changed.split("\0"))
            if (path && !path.startsWith(".vibe/tasks/") && !path.startsWith(".vibe/sessions/") && path !== ".vibe/progress.md")
                all.add(path);
    }
    if (scope?.targets?.length) {
        for (const target of scope.targets) {
            if (isAbsolute(target) || target.includes("\\") || target.split("/").some(s => !s || s === "." || s === ".." || s === ".git"))
                throw new Error("Unsafe verification target");
            const targetRoot = resolve(canonical, target);
            if (!await realpath(targetRoot).then(real => real === targetRoot).catch(() => false))
                throw new Error(`Verification target is unavailable or unsafe: ${target}`);
            let targetGit;
            try {
                targetGit = execFileSync("git", ["-C", targetRoot, "rev-parse", "--show-toplevel"], { encoding: "utf8", timeout: 10000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
            }
            catch {
                continue;
            }
            if (await realpath(targetGit) !== targetRoot)
                throw new Error(`Verification target is not a repository root: ${target}`);
            let head;
            try {
                head = execFileSync("git", ["-C", targetRoot, "rev-parse", "--verify", "HEAD"], { encoding: "utf8", timeout: 10000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
            }
            catch {
                head = "unborn";
            }
            hash.update(JSON.stringify(["target", target, head]));
            const changed = [head === "unborn" ? execFileSync("git", ["-C", targetRoot, "ls-files", "-z"], { encoding: "utf8", timeout: 10000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }) : execFileSync("git", ["-C", targetRoot, "diff", "--name-only", "--no-renames", "-z", "HEAD", "--"], { encoding: "utf8", timeout: 10000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }), execFileSync("git", ["-C", targetRoot, "ls-files", "--others", "--exclude-standard", "-z"], { encoding: "utf8", timeout: 10000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] })].join("");
            for (const path of changed.split("\0"))
                if (path && !path.endsWith("/") && !path.startsWith(".vibe/tasks/") && !path.startsWith(".vibe/sessions/") && path !== ".vibe/progress.md")
                    all.add(target === "." ? path : `${target}/${path}`);
        }
    }
    for (const dependency of scope?.dependencies ?? [])
        all.add(dependency);
    const explicit = new Set([...paths, ...(scope?.dependencies ?? [])]);
    const excluded = new Set();
    for (const item of scope?.exclusions ?? []) {
        if (!item.path || isAbsolute(item.path) || item.path.includes("\\") || item.path.split("/").some(s => !s || s === "." || s === ".." || s === ".git"))
            throw new Error(`Unsafe verification exclusion: ${item.path}`);
        if (explicit.has(item.path))
            throw new Error(`Verification exclusion cannot remove an explicit artifact or dependency: ${item.path}`);
        excluded.add(item.path);
    }
    const sorted = [...all].filter(path => !excluded.has(path)).sort();
    const dependencies = new Set(scope?.dependencies ?? []);
    for (const path of sorted) {
        if (isAbsolute(path) || path.includes("\\") || path.split("/").some(s => !s || s === "." || s === ".." || s === ".git"))
            throw new Error("Unsafe artifact path");
        if (path.startsWith(".vibe/tasks/") || path.startsWith(".vibe/sessions/"))
            throw new Error("Task and Session control records cannot be verification artifacts");
        const sourceRoot = dependencies.has(path) ? canonicalMemoryRoot : canonical;
        const file = resolve(sourceRoot, path);
        // Inspect every existing ancestor, including a missing file's parent, to reject symlink escapes.
        let current = sourceRoot;
        for (const segment of path.split("/")) {
            current = resolve(current, segment);
            try {
                if ((await lstat(current)).isSymbolicLink())
                    throw new Error(`Symlink artifact: ${path}`);
            }
            catch (e) {
                if (e.code !== "ENOENT")
                    throw e;
            }
        }
        let stat;
        try {
            stat = await lstat(file);
        }
        catch (e) {
            if (e.code !== "ENOENT")
                throw e;
        }
        if (!stat) {
            hash.update(JSON.stringify([path, "missing"]));
            continue;
        }
        if (!stat.isFile() || relative(sourceRoot, await realpath(file)).startsWith(`..${sep}`))
            throw new Error(`Not a regular artifact file: ${path}`);
        const content = createHash("sha256");
        for await (const chunk of createReadStream(file))
            content.update(chunk);
        hash.update(JSON.stringify([path, stat.mode & 0o777, content.digest("hex")]));
    }
    return { root: canonical, ...(memoryRoot ? { memoryRoot: canonicalMemoryRoot } : {}), paths: sorted, digest: hash.digest("hex"), ...(scope ? { scope } : {}) };
}
export async function evidenceCurrent(evidence) {
    try {
        return (await fingerprintArtifacts(evidence.root, evidence.paths, evidence.scope, evidence.memoryRoot)).digest === evidence.digest;
    }
    catch {
        return false;
    }
}
