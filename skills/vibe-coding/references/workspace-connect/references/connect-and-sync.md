# Workspace connect

Use this for project bootstrap, Key binding, local/offline initialization, sync status, conflict resolution, disconnect, or automatic-sync questions.

## Intent and authority

- Resolve the project memory root: the nearest owner of `.vibe/` according to the shared worktree rule, or the canonical Git top-level/explicit non-Git root for a fresh project. The authorized `connect` command accepts a fresh root with no `.vibe/` and downloads the remote template/records; do not run offline initialization first. Do not use a nested Git repository as the memory root.
- Workbench creation plus Key binding is the default. Local/offline initialization is explicit-only.
- A Key selects one workspace; it does not select or rename the directory.
- Loading this reference is not consent to create, import, rebind, or resolve a conflict.
- The connector owns private credential storage. Never write a Key into a Task, `.vibe/` file, source file, log, or reply; do not echo it.

## Choose the path

- **Local/offline (explicit only):** use the bundled CLI `project prepare-init` / `project apply-init`. It must not contact Workbench, use a Key, or overwrite an existing `.vibe/` or `AGENTS.md`. Do not fall back to remote creation.
- **Remote, no Key:** ask for an existing Key, or obtain explicit authorization to create/import a workspace via [Workbench remote operations](../../workbench-remote-ops/SKILL.md).
- **Remote, Key supplied:** bind with the flow below. An explicit connect request with a Key authorizes that first binding, not a later silent rebind.

## Bind and verify

1. Run `node <plugin-root>/scripts/vibe.mjs workbench status --input <json>`. `not_bound` or `bound:false` means unbound. Status describes the current binding; it does not prove which workspace a new Key reaches.
2. Run `node <plugin-root>/scripts/vibe.mjs workbench connect --input <json>` with the resolved project root and Key. Prefer the existing binding's `serverUrl`; use a configured URL only when no binding exists. For public networks require verified HTTPS; never bypass certificate validation.
3. If the result is `bound_to_other`, show the current workspace identity/type and obtain permission before `workbench disconnect` and reconnect. Do not disconnect based on an unverified Key.
4. Distinguish `connected`, `already_connected`, and `bound_to_other` using the returned `sync.ok`, `lastError`, `halted`, `warnings`, `conflicts`, and `pending`. Binding success does not prove first-sync success. Report only observed facts; do not invent transfer counts.

## Sync and conflicts

- The plugin-owned worker runs normally every 10 seconds and applies a 2-second debounce after managed file changes. It is independent of chats and Hooks. Do not call `workbench sync` repeatedly.
- Use `workbench status` for status. Use `workbench sync` only for an explicit user request or a necessary immediate fallback, not as polling.
- Initial reconciliation: equal content is already in sync; local-only files upload; remote-only files download; different content at the same path preserves the local version privately and applies the remote version. Skipped files are warnings, not deletions or conflicts.
- Resolve only with the user's decision and exact path: `keep_remote`, `keep_local`, `merged` (requires content), `accept_delete`, or `keep_modified`. `keep_local`/`keep_modified` uses the saved conflict copy, not necessarily the latest local edit.
- If a resolution returns `cloud_changed`, present the refreshed state and obtain a new decision; do not blindly repeat the previous choice.

## Failure and recovery

- Rejected/unknown Key or archived workspace: report the actual error and ask the user to verify credentials. Do not guess, rotate, or retry blindly.
- An initial bind failure is distinct from a post-bind sync failure. Transient failures use the existing backoff; authorization/archive failures halt sync.
- The same remote identity (normalized URL plus workspace ID) resumes retained private state; a different identity does not inherit it.
- Disconnect removes only this device's binding and Key. Local logs and private recovery state remain. Never edit device state directly.
- Finish with the root, workspace/type when known, binding and actual sync outcome, material warnings, and the next action. A simple connection does not need a separate document or Task.

## Codex specifics

- The CLI entry point is `node <plugin-root>/scripts/vibe.mjs workbench <operation> --input <json>`; the six operations are `connect`, `status`, `sync`, `conflicts`, `resolve`, and `disconnect`.
- Binding, credentials, and sync state live under `$CODEX_HOME/vibe-worklog/<root-hash>/` (default `~/.codex/vibe-worklog/<root-hash>/`). For an existing installation, set `VIBE_WORKBENCH_LEGACY_STATE_DIR` to the absolute old per-project state directory. Migration copies only missing entries once; do not infer the old location.
- There is no host `/reload` step. An authorized connect triggers the first sync and starts the plugin-owned worker. Every later Vibe CLI invocation is an idempotent worker recovery point. If first sync fails after binding, status, retry, or disconnect still operate on that canonical root; no local template is silently substituted.



