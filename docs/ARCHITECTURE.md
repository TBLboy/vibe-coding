# Architecture

## Product boundary

This repository is one Codex plugin. The branch root is the source root, package root, and installed plugin root. There is no second host adapter, no compatibility layer, and no nested plugin directory.

## Runtime layers

```text
scripts/vibe.mjs
        |
        v
runtime/cli.ts  --->  runtime/project.ts
        |              runtime/task.ts ---> runtime/core/*
        |
        +----------->  runtime/workbench/api.ts
                              |
                              +--> runtime/workbench/{binding,mirror,device-state,...}
                              +--> shared/team-contracts/*
```

- `runtime/cli.ts` is the command dispatcher. Every non-disconnect command with a workspace root also performs best-effort worker recovery.
- `runtime/project.ts` resolves the project memory root and creates the local `.vibe/` template without overwriting existing project rules.
- `runtime/task.ts` owns the public Task lifecycle. The schema and transition rules live in `runtime/core/` and `schemas/task.schema.json`.
- `runtime/workbench/` owns binding, credentials, sync planning, mirroring, conflict handling, worker lifecycle, and device-private state.
- `shared/team-contracts/` defines the file set, path validation, manifests, and change-feed messages shared with the Workbench service.

## Task contract

A Task is optional for ordinary work and mandatory only for work that requires durable recovery, tracking, or strict review. The public Task is the only lifecycle state; the Codex receipt is a single private file used to prove ownership and bind reviewer verdicts. Operations are digest-guarded, but cross-process mutation locking is deliberately not assumed.

The state machine is authoritative:

```text
prepare -> implement -> verify -> complete
                         |           ^
                         +-> review -+
```

Blocked, failed, cancelled, and stale-evidence branches are explicit transitions. A strict reviewer verdict is accepted only when both the Task digest and evidence digest match the values captured at review launch.

## Workbench contract

The project owns `AGENTS.md`, `.vibe/`, and `.agents/skills/`. Device-private state never enters those shared asset trees. Binding, credentials, conflict recovery, worker metadata, and logs live under:

```text
$CODEX_HOME/vibe-worklog/<root-hash>/
```

The worker is plugin-owned and idempotent. It provides a 10-second periodic sync and a 2-second debounce after managed file changes, independent of chats and Hooks. Change-feed pages are bounded to 25 records, and large or slow syncs checkpoint the manifest after each applied change and resume on the next pass; budget exhaustion is progress, not network failure. An unbound or disabled plugin fails closed without starting a sync.

## Packaging boundary

```text
.codex-plugin/plugin.json     manifest
skills/vibe-coding/           installed route Skill
scripts/vibe.mjs              CLI entry
dist/                         compiled JavaScript and copied template
```

The build compiles only the actual runtime import graph. The released JavaScript is self-contained and has no dependency on TypeScript or npm packages at runtime. `.agents/plugins/marketplace.json` points at the repository root, so installation does not search a nested package.