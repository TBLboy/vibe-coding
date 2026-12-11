import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const skillRoot = join(root, "skills", "vibe-coding");
const domains = [
  "business-design",
  "engineering-design",
  "engineering-delivery",
  "engineering-quality",
  "project-knowledge",
  "codex-operations",
  "reviewer",
  "workspace-connect",
  "workbench-remote-ops",
] as const;

function links(markdown: string): string[] {
  return [...markdown.matchAll(/\[[^\]]+\]\(([^)]+)\)/gu)]
    .map(match => match[1])
    .filter(target => !/^https?:/iu.test(target));
}

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}

test("top-level router points to nine complete domain Skills and no flat references", async () => {
  const references = join(skillRoot, "references");
  const entries = await readdir(references, { withFileTypes: true });
  assert.ok(!entries.some(entry => entry.isFile() && entry.name.endsWith(".md")));
  assert.deepEqual(entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort(), [...domains].sort());

  const router = await readFile(join(skillRoot, "SKILL.md"), "utf8");
  assert.match(router, /Read only one primary domain entry/);
  for (const target of links(router)) {
    assert.ok(await exists(resolve(dirname(join(skillRoot, "SKILL.md")), target)), `broken router link: ${target}`);
  }
  assert.match(router, /references\/workspace-connect\/SKILL\.md/);
});

test("each domain has SKILL, secondary references, and non-implicit policy", async () => {
  for (const domain of domains) {
    const dir = join(skillRoot, "references", domain);
    const skillPath = join(dir, "SKILL.md");
    const skill = await readFile(skillPath, "utf8");
    assert.match(skill, /^---\r?\nname: /u, domain);
    assert.match(skill, /^description: /mu, domain);
    assert.match(skill, /## Boundary and inputs/u, domain);
    assert.match(skill, /## Core method/u, domain);
    assert.match(skill, /## Secondary routing/u, domain);
    assert.match(skill, /## Completion/u, domain);
    const policy = await readFile(join(dir, "agents", "openai.yaml"), "utf8");
    assert.match(policy, /allow_implicit_invocation:\s*false/u, domain);
    const detail = await readdir(join(dir, "references"));
    assert.ok(detail.some(name => name.endsWith(".md")), `${domain} has no reference detail`);
    for (const target of links(skill)) {
      assert.ok(await exists(resolve(dirname(skillPath), target)), `${domain} broken link: ${target}`);
    }
  }
});

test("migrated domain references preserve reviewer and Workbench critical contracts", async () => {
  const reviewer = await readFile(join(skillRoot, "references", "reviewer", "references", "reviewer-contract.md"), "utf8");
  assert.match(reviewer, /reviewedTaskDigest/);
  assert.match(reviewer, /reviewedEvidenceDigest/);
  assert.match(reviewer, /Do not edit files/);
  assert.match(reviewer, /Do not call or delegate to another sub-agent/);
  assert.match(reviewer, /exactly one JSON object/);

  const connect = await readFile(join(skillRoot, "references", "workspace-connect", "references", "connect-and-sync.md"), "utf8");
  assert.match(connect, /normally every 10 seconds/);
  assert.match(connect, /2-second debounce/);
  assert.match(connect, /keep_remote/);
  assert.match(connect, /\$CODEX_HOME\/vibe-worklog/);
  assert.match(connect, /VIBE_WORKBENCH_LEGACY_STATE_DIR/);

  const remote = await readFile(join(skillRoot, "references", "workbench-remote-ops", "references", "operations-guide.md"), "utf8");
  assert.match(remote, /GET \/api\/workspaces/u);
  assert.match(remote, /Archive requires explicit confirmation/u);
  assert.match(remote, /Never dump environment/u);
});

test("installed router is closed over core methods and excludes unrelated specialist routes", async () => {
  const installed = await readdir(dirname(skillRoot), { withFileTypes: true });
  assert.deepEqual(installed.filter(e => e.isDirectory()).map(e => e.name), ["vibe-coding"]);
  const visited = new Set<string>();
  const walk = async (file: string): Promise<void> => {
    if (visited.has(file)) return;
    visited.add(file);
    const content = await readFile(file, "utf8");
    assert.doesNotMatch(content, /vibe_task_control\(|vibe-engineering-spec|vibe-design|vibe-build|vibe_set_session_mode/);
    for (const target of links(content)) {
      const next = resolve(dirname(file), target);
      const inside = relative(skillRoot, next);
      assert.ok(inside && !inside.startsWith("..") && !isAbsolute(inside), `link escapes installed Skill: ${file}: ${target}`);
      assert.ok(await exists(next), `broken installed reference: ${file}: ${target}`);
      if (next.endsWith(".md")) await walk(next);
    }
  };
  await walk(join(skillRoot, "SKILL.md"));
  const preserved = {
    "business-design/SKILL.md": [/premise consistency/i, /countermodel/i, /mechanism leakage/i, /semantic increment/i, /scope relevance/i, /direct implications/i, /proposed completions/i, /open choices/i, /including zero/i, /different workflow, interface or data model/i, /handoff to observable behavior/i, /errors discoverable/i],
    "business-design/references/method.md": [/business domain entry/i, /when freezing a baseline/i],
    "engineering-delivery/SKILL.md": [/necessary implementation/i, /necessary preservation/i, /optional improvements/i, /user decisions/i, /prediction/i, /discriminating check/i],
    "reviewer/SKILL.md": [/obtainable evidence gap/i, /material requirement is demonstrably unmet/i, /essential evidence is unavailable/i, /requiresUserDecision: false/],
    "engineering-design/references/task-decomposition.md": [/vertical slices/i, /dependencies/i, /cycles/i, /doneWhen/, /not Runtime state/],
    "engineering-design/references/architecture-decisions.md": [/state owners/i, /failure paths/i, /no-change|doing nothing|retaining the current design/i, /counterexamples/i, /stop condition/i],
    "engineering-quality/references/change-preservation.md": [/merge base/i, /merge_result_tree/, /Forward \(Addition\)/, /Backward \(Preservation\)/, /Capability and contract ledger/, /Engineering decision inventory/],
    "project-knowledge/references/codebase-investigation.md": [/production|entry points/i, /candidate business atoms/i, /evidence-derived/, /static import graph/i, /breadth first/i],
  };
  for (const [rel, markers] of Object.entries(preserved)) {
    const file = join(skillRoot, "references", rel);
    assert.ok(visited.has(file), `unreachable core method: ${rel}`);
    const content = await readFile(file, "utf8");
    for (const marker of markers) assert.match(content, marker, rel);
  }
  for (const file of visited) assert.doesNotMatch(file, /(?:paper-reading|ui-design|source-code-tutoring|scenario-product-walkthrough|web-research-tooling|skill-authoring)(?:\/|\.md$)/i);
});

