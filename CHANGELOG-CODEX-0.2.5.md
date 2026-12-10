# Codex 0.2.5 — Plugin-Owned Workbench Sync

- Replaced Hook-driven synchronization with a plugin-owned per-project worker.
- Matched OpenCode behavior: startup sync, 10-second periodic sync, and 2-second file-change debounce.
- Removed Hook registration, Session/Host liveness checks, Activity/Urgent markers, and prompt-triggered sync from the active path.
- Added recursive file watching for `.vibe/`, `.agents/skills/`, and `AGENTS.md`, with periodic scanning as the reliability fallback.
- Added idempotent worker recovery through `connect` and every Vibe CLI invocation.
- Kept disconnect ordering, single-worker locking, plugin-disable fail-closed behavior, and shared TeamMirror contracts.
- Added `windowsHide` to worker and plugin-state subprocesses.
