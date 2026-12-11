---
name: codex-operations
description: Operate the bundled Vibe Coding CLI in Codex: project inspection/initialization, Task lifecycle, evidence transitions, strict review application, and Workbench commands.
---

# Codex operations

## Boundary and inputs

Own deterministic CLI invocation and interpretation. Do not treat the CLI as a planner, start duplicate Tasks, edit Task JSON directly, or fabricate receipts/evidence. Inputs: authorized absolute `workspaceRoot`, current Task and digest, exact event/evidence payload, and the installed `<plugin-root>`.

## Core method

Use `node <plugin-root>/scripts/vibe.mjs <group> <action> --input <json-file>`. Keep input JSON outside the shared `.vibe/` tree. For Task mutation, call `task get` immediately before the write and pass its `taskDigest` as `expectedTaskDigest`. Follow the existing state machine; use only supported events. The CLI controls only Tasks with a matching device-private receipt under `$CODEX_HOME/vibe-coding/task-receipts/`.

For initialization, inspect first and use the root-bound preview token plus explicit approval. Never overwrite an existing `.vibe/` or `AGENTS.md` silently. For Workbench, use the documented Workbench operations; automatic sync is the normal path, not repeated manual `sync`.

## Secondary routing

Read [the operations reference](references/operations.md) for every input/output, evidence, receipt, error, and Workbench contract. Read engineering delivery or quality for when to create a Task and what evidence to submit.

## Completion

Return the command outcome, relevant paths, Task ID/status, verification or review binding, and any actionable error. Never echo a Workbench Key.
