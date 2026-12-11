---
name: vibe-coding
description: Use this Skill when the user asks for Vibe Coding work in an existing or fresh project, including project bootstrap and .vibe memory, business clarification, engineering design or delivery, quality review, project knowledge maintenance, Task lifecycle operations, Workbench binding or automatic-sync operations, or a strict independent Codex review. Do not use it for ordinary Codex work that does not ask for Vibe Coding.
---

# Vibe Coding

This is a routing Skill, not a mandatory lifecycle. Treat the user's request and the project's existing `.vibe/` records as authoritative. Do not create process ceremony when the task does not need it.

## Route first

1. Decide whether the work is ordinary Codex work, a Vibe Coding consultation, or a durable engineering task.
2. Use the existing project `AGENTS.md`, code, tests, and relevant `.vibe/` records before changing behavior. Apply only rules for tools that this Codex host actually provides; never emulate missing tools, create Session files, or modify stable project rules without approval.
3. Read only one primary domain entry for the request, then only the secondary detail it names:
   - [business design](references/business-design/SKILL.md) to clarify intent, derive business rules, assess a feature's value, or establish a requirement baseline;
   - [engineering design](references/engineering-design/SKILL.md) for material technical design, architecture decisions, executable specifications or task decomposition;
   - [engineering delivery](references/engineering-delivery/SKILL.md) for approved implementation, change impact, fault diagnosis, or verification handoff;
   - [engineering quality](references/engineering-quality/SKILL.md) for business/code/test alignment, evidence design, explicit change-preservation review, or strict-review preparation;
   - [project knowledge](references/project-knowledge/SKILL.md) for evidence-grounded repository understanding, durable progress, lessons, requirements, or defects;
   - [Codex operations](references/codex-operations/SKILL.md) for project inspection/initialization, Task CLI operations, or exact command inputs;
   - [Reviewer](references/reviewer/SKILL.md) only for a strict Task in `review`;
   - [workspace connect](references/workspace-connect/SKILL.md) for project bootstrap, Key binding, local/offline initialization, sync status, conflict resolution, or disconnect;
   - [Workbench remote operations](references/workbench-remote-ops/SKILL.md) for workspace administration, server health/deployment, or sync troubleshooting.
4. Do not preload every domain or force a full lifecycle. This installed router and its internal references are the complete Codex Skill; do not load unrelated repository Skills as routes. Specialist UI, paper, tutoring, product walkthrough, generic web tooling and Skill authoring are deliberately outside this router. A simple edit can be delivered directly with proportionate verification. The domain Skills set `allow_implicit_invocation: false`; loading one is an explicit routing decision, not a second top-level capability.

## Task depth

Honor the user's explicit choice for the current task: `fast`, `balanced`, or `strict`. If the user does not state one, use balanced. Do not persist a Codex session mode. Once a Task starts, its policy is frozen.

Use the existing `shouldCreateTask` semantics:

- any of the eight durable signals creates a Task: cross-session work, recovery need, durable blocker, multiple independently trackable deliverables, persistent acceptance criteria, material decision, high risk, or durable deliverable;
- ordinary consultation creates none;
- fast creates none without a durable signal;
- balanced creates one for non-trivial multi-step or cross-file work;
- strict creates one for engineering implementation or durable tracking, not for ordinary consultation.

## Workbench operations

For an existing binding, the plugin performs automatic two-way sync; do not call `workbench sync` in a loop. Use the bundled CLI only for an explicit operation:

```text
node <plugin-root>/scripts/vibe.mjs workbench status --input <json>
node <plugin-root>/scripts/vibe.mjs workbench connect --input <json>
node <plugin-root>/scripts/vibe.mjs workbench sync --input <json>
node <plugin-root>/scripts/vibe.mjs workbench conflicts --input <json>
node <plugin-root>/scripts/vibe.mjs workbench resolve --input <json>
node <plugin-root>/scripts/vibe.mjs workbench resolve-batch --input <json>
node <plugin-root>/scripts/vibe.mjs workbench disconnect --input <json>
```

Read the workspace-connect domain before the first connect, sync, conflict, or disconnect operation. Private binding, credentials, and sync state live under `$CODEX_HOME/vibe-worklog/<root-hash>/` (default `~/.codex/vibe-worklog/<root-hash>/`); never create a separate binding directory or edit that state directly. For an existing installation, set `VIBE_WORKBENCH_LEGACY_STATE_DIR` to the absolute old per-project state directory; migration copies only missing files once.

## Strict review

For a strict Task, after verification reaches `review`, create a **fresh native Codex sub-agent** with `fork_context=false`. Do not reuse the implementation agent or an old reviewer. The reviewer receives the current Task, review binding, scope, verification, and relevant evidence, and returns one JSON object containing:

```json
{
  "reviewedTaskDigest": "<reviewBinding.taskDigest>",
  "reviewedEvidenceDigest": "<reviewBinding.evidenceDigest or null>",
  "verdict": "go | conditional | no-go",
  "findings": [
    {
      "severity": "critical | major | minor",
      "requirement": "rule or acceptance",
      "location": "path:line",
      "problem": "observed defect",
      "requiredChange": "specific correction"
    }
  ],
  "requiresUserDecision": false
}
```

The reviewer must inspect only: no builds/tests, arbitrary shell, network effects, edits to code, Task JSON, acceptance or policy. The reviewer must not call or delegate to another sub-agent. Prefer native read-only tools; if a shell is the only inspection mechanism, use it only when the host actually enforces bounded read-only access and the command is inspection-only. If a real fresh child cannot successfully complete, leave strict work pending/blocked; never self-review or invent a child result. This is an assignment boundary, not an enforced host permission sandbox. Use actual digest values (JSON null, not the string "null", where there is no evidence digest); a go has no findings and no pending user decision. The main Agent owns repairs and binds the genuine child verdict to the exact reviewed Task/evidence digests through the CLI.

## Native First

Do not add host intervention unrelated to the core workflow: do not intercept Codex context, planning, or permissions, and do not require a fixed set of stages. The plugin-owned Workbench worker performs automatic sync with a 10-second periodic cycle and a 2-second file-change debounce. Hooks do not start, schedule, or execute project-log sync. If the plugin is disabled or removed, the project's code, Git history, and `.vibe/` records remain usable with ordinary Codex.

