---
name: vibe-coding
description: Use this Skill when the user asks for Vibe Coding work in a project using .vibe memory, including business clarification, engineering design or delivery, quality review, project knowledge maintenance, Task lifecycle operations, or a strict independent Codex review. Do not use it for ordinary Codex work that does not ask for Vibe Coding.
---

# Vibe Coding

This is a routing Skill, not a mandatory lifecycle. Treat the user's request and the project's existing `.vibe/` records as authoritative. Do not create process ceremony when the task does not need it.

## Route first

1. Decide whether the work is: ordinary Codex work, a Vibe Coding consultation, or a durable engineering task.
2. Use the existing project `AGENTS.md`, code, tests, and relevant `.vibe/` records before changing behavior. The shared template can contain conditional rules for another host’s roles and Session tools; they apply only where that host actually provides those capabilities. Never emulate missing tools, create Session files, or modify stable project rules without approval.
3. Read only the reference documents needed for this request:
   - [business design](references/business-design.md) for ambiguous business intent or frozen requirements;
   - [engineering design](references/engineering-design.md) for material technical design;
   - [engineering delivery](references/engineering-delivery.md) for an approved implementation;
   - [engineering quality](references/engineering-quality.md) for verification, alignment, or strict review;
   - [project knowledge](references/project-knowledge.md) for durable progress, lessons, requirements, or defects.
4. Use [Codex operations](references/codex-operations.md) when inspecting/initializing a project or controlling a Task.
5. Use [reviewer prompt](references/reviewer-prompt.md) only for a strict Task in `review`.

Never preload every reference or force a full lifecycle. A simple edit can be delivered directly with proportionate verification.

## Task depth

Honor the user’s explicit choice for the current task: `fast`, `balanced`, or `strict`. If the user does not state one, use balanced. Do not persist a Codex session mode. Once a Task starts, its policy is frozen.

Use the existing `shouldCreateTask` semantics:

- any of the eight durable signals creates a Task: cross-session work, recovery need, durable blocker, multiple independently trackable deliverables, persistent acceptance criteria, material decision, high risk, or durable deliverable;
- ordinary consultation creates none;
- fast creates none without a durable signal;
- balanced creates one for non-trivial multi-step or cross-file work;
- strict creates one for engineering implementation or durable tracking, not for ordinary consultation.

## Task control

When a Task is needed, run the bundled CLI:

```text
node <plugin-root>/scripts/vibe.mjs task start --input <json-file>
node <plugin-root>/scripts/vibe.mjs task get --input <json-file>
node <plugin-root>/scripts/vibe.mjs task transition --input <json-file>
node <plugin-root>/scripts/vibe.mjs task apply-review --input <json-file>
```

The CLI is a thin caller of the existing core. It does not run a plan, schedule work, or replace Codex's native tools. Read the operations reference before the first mutation.

`<plugin-root>` is the installed plugin directory containing `.codex-plugin/plugin.json`; this Skill is at `<plugin-root>/skills/vibe-coding/SKILL.md`.

For project initialization, use `project inspect`, `project prepare-init`, and `project apply-init`; never overwrite an existing `.vibe/` or `AGENTS.md` without explicit user approval.

## Strict review

For a strict Task, after verification reaches `review`, create a **fresh native Codex sub-agent** with `fork_context=false`. Do not reuse the implementation agent or an old reviewer. The reviewer receives the current Task, review binding, scope, verification, and relevant evidence, and returns one JSON object containing:

- `reviewedTaskDigest`
- `reviewedEvidenceDigest`
- `verdict`
- `findings`
- `requiresUserDecision`

The reviewer must not edit code, Task JSON, acceptance criteria, or policy, and must not call or delegate to another sub-agent. It performs only the bounded read-only inspection of this Task. No special read-only sandbox is required. If it modifies reviewed assets, the review is invalid and the affected evidence is stale. Apply the verdict only through `task apply-review`; old or mismatched digests must be rejected.

## Native First

Do not install hooks, start a background service, intercept Codex context or planning, or require a fixed set of stages. If the plugin is disabled or removed, the project's code, Git history, and `.vibe/` records remain usable with ordinary Codex.
