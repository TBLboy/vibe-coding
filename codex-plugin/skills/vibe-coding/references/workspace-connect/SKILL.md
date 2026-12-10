---
name: workspace-connect
description: Bind a Vibe Coding project to one Workbench workspace, inspect shared sync status, use automatic two-way sync, resolve conflicts by user decision, or disconnect safely.
---

# Workspace connect

## Boundary and inputs

Own project bootstrap, Key binding, local/offline choice, shared status, conflict resolution, and disconnect. Do not administer the server, choose a conflict side, expose a Key, create a second binding, or silently switch workspaces. Inputs: resolved project memory root, existing binding/server URL, user-supplied Key or explicit offline choice, and current sync/conflict state.

## Core method

Resolve the existing `.vibe/` memory root or the canonical Git top-level/explicit non-Git root for a fresh project. Do not create a local template before an authorized remote connection: the first sync downloads the remote workspace records. Remote creation plus Key binding is the default; local/offline initialization is explicit-only. A Key selects one workspace and never renames the directory. Prefer the existing binding URL; require verified HTTPS on public networks. `connect` reports binding success separately from first-sync outcome.

For a bound project, the plugin-owned worker runs a 10-second periodic sync and a 2-second debounce after managed file changes. Hooks are not part of this lifecycle. Do not poll `workbench sync`. Use `status` for local read-only inspection, `sync` only for an explicit immediate request or fallback, and `conflicts`/`resolve` only with the user's exact path and choice. Disconnect only this device's binding and Key; preserve local logs and private recovery state.

## Secondary routing

Read [the connect and sync reference](references/connect-and-sync.md) for six-operation details, URL/Key rules, conflict values, failures, and Codex-specific behavior. Use [Workbench remote operations](../workbench-remote-ops/SKILL.md) only for administrator or server work.

## Completion

Report the root, workspace/type when known, binding status, actual sync outcome, warnings, conflicts, and next action. Never report binding success as first-sync success.

