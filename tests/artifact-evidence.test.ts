import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fingerprintArtifacts } from "../runtime/core/artifact-evidence.ts";

const git = (cwd: string, args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

test("scoped evidence collects only the declared repository and explicit dependencies", async t => {
  const root = await mkdtemp(join(tmpdir(), "vibe-evidence-scope-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repoA = join(root, "repo-a"), repoB = join(root, "repo-b");
  await mkdir(repoA, { recursive: true }); await mkdir(repoB, { recursive: true });
  for (const repo of [repoA, repoB]) {
    git(repo, ["init", "--quiet"]);
    git(repo, ["config", "user.email", "vibe@test.invalid"]);
    git(repo, ["config", "user.name", "Vibe Test"]);
    await writeFile(join(repo, "tracked.txt"), `${repo}\n`);
    git(repo, ["add", "."]); git(repo, ["commit", "--quiet", "-m", "initial"]);
  }
  await writeFile(join(repoA, "new.txt"), "new\n");
  await writeFile(join(repoB, "new.txt"), "must not enter evidence\n");
  await writeFile(join(root, "AGENTS.md"), "shared rules\n");
  const evidence = await fingerprintArtifacts(root, ["repo-a/tracked.txt", "AGENTS.md"], {
    kind: "files", targets: ["repo-a"], dependencies: ["AGENTS.md"], exclusions: [],
  }, root);
  assert.ok(evidence.paths.includes("repo-a/new.txt"));
  assert.ok(evidence.paths.includes("repo-a/tracked.txt"));
  assert.ok(evidence.paths.includes("AGENTS.md"));
  assert.ok(!evidence.paths.some(path => path.startsWith("repo-b/")));
  assert.equal((await readFile(join(repoB, "new.txt"), "utf8")).trim(), "must not enter evidence");
});

test("scoped evidence rejects a target that is not a repository root", async t => {
  const root = await mkdtemp(join(tmpdir(), "vibe-evidence-boundary-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "nested"), { recursive: true });
  await assert.rejects(
    fingerprintArtifacts(root, [], { kind: "non_file", targets: ["../outside"], dependencies: [], exclusions: [] }, root),
    /Unsafe verification target/,
  );
});

test("an exclusion cannot remove an explicit artifact or dependency", async t => {
  const root = await mkdtemp(join(tmpdir(), "vibe-evidence-exclusion-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "kept.txt"), "kept\n");
  await assert.rejects(
    fingerprintArtifacts(root, ["kept.txt"], { kind: "files", targets: [], dependencies: [], exclusions: [{ path: "kept.txt", reason: "trying to hide it" }] }, root),
    /cannot remove an explicit artifact or dependency/,
  );
});
