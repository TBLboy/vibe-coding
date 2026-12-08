# Vibe Coding for Codex

This package is a minimal Codex plugin. It provides one routing Skill, five on-demand engineering method references, and a thin CLI over the existing Vibe runtime core.

## Install from the local marketplace

From a Codex installation that supports plugins:

```text
codex plugin marketplace add <path-to-team-workspace-plugin>
codex plugin add vibe-coding@vibe-coding-local
```

Use an isolated `CODEX_HOME` when testing. A new thread is required for newly installed Skills to appear. The bundled CLI can be run explicitly:

```text
node <installed-plugin>/scripts/vibe.mjs --version
node <installed-plugin>/scripts/vibe.mjs project inspect --input input.json
```

## Boundaries

- Existing `.vibe/` project memory, Task Schema, state machine, and evidence remain authoritative.
- The CLI is a host adapter only. It does not run a plan, schedule tasks, or install hooks.
- The first phase is single-Task serial. It does not claim cross-process locking.
- Strict review uses a fresh native Codex sub-agent and binds its verdict to the reviewed Task and evidence digests.
- Device-private state is limited to `$CODEX_HOME/vibe-coding/task-receipts/`.

## Update and remove

Rebuild the package with `npm run build:codex`, verify that `plugin.json`, the Skill, and `vibe.mjs` report the same version, then install the new version in a fresh test profile or update the marketplace source. Removing the plugin leaves project `.vibe/` data, code, and Git history intact.

```text
codex plugin remove vibe-coding@vibe-coding-local
```

The marketplace warning about temporary `CODEX_HOME` PATH aliases is expected during isolated probes and is not a plugin failure.
