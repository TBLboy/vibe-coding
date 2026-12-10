# Vibe Coding for Codex — 0.2.4

One routing Skill, nine on-demand domain Skills, a deterministic CLI, and official Hooks for Workbench automatic sync. The plugin reuses the existing `.vibe/` memory, Task Schema, policy/state machine, evidence rules, and OpenCode Workbench binding/credentials. It does not create a second project identity, binding, or asset format.

## What changed in 0.2.4

- Fixed Windows Hook execution by using the host-expanded `${PLUGIN_ROOT}` variable. The previous `$PLUGIN_ROOT` spelling caused every Workbench Hook to exit with code 1 before the plugin could register the host or start the daemon.
- Bound projects keep syncing between chats while their verified Codex host is running.

## Previous 0.2.3 behavior

- Kept the daemon alive between chats while a verified Codex host remained attached.

## Previous 0.2.2 behavior

- Fresh authorized remote connection works before `.vibe/` exists. The first sync downloads the remote records; offline initialization remains an explicit alternative.
- The shared operation lock and daemon lock use generation-specific ownership, recover confirmed dead owners, and preserve ambiguous legacy locks rather than guessing from age. Stop both hosts and old daemons before updating both client implementations; no shared assets or binding migration is required.
- Five core engineering domains retain detailed task decomposition, architecture decisions and decision-critical technical research, repository cognition, and forward/backward change preservation. No extra specialist Skill is installed or routed.
- Strict review still needs actual successful native child execution; the CLI cannot independently attest child identity or permission isolation.

## Previous 0.2.1 behavior

- The top-level `vibe-coding` Skill is only a router. The nine domains live under `skills/vibe-coding/references/<domain>/` with their own `SKILL.md`, `agents/openai.yaml` (`allow_implicit_invocation: false`), and detail references.
- A bound project now performs automatic two-way Workbench sync through `SessionStart`/`UserPromptSubmit`/`PostToolUse`/`Stop`/`SessionEnd` Hooks and one detached daemon per project.
- Project-scoped Skills use the host-neutral `.agents/skills/` path shared with OpenCode; `.opencode/skill/` is not accepted as a public sync path.
- Defaults: 10-second periodic sync, 2-second write debounce, bounded pre-prompt sync. Unbound projects make no Workbench requests.
- Disconnect stops the project daemon before removing the device binding and Key. Manifest, conflicts, recovery files, and local `.vibe/` records remain.

## Install from the local marketplace

Keep `.agents/plugins/marketplace.json` and `codex-plugin/` together at the repository root. The repository marketplace is named `vibe-coding-local`; confirm the actual configured marketplace before updating.

```text
codex plugin list
codex plugin remove vibe-coding@vibe-coding-local
codex plugin add vibe-coding@vibe-coding-local
```

Removing the cached plugin does not delete project `.vibe/` records or Workbench state. Start a new Codex session after updating; if the host reports “Hooks need review”, inspect and trust the five Workbench Hooks once. Hook trust is bound to the installed plugin installation and changes to `hooks/hooks.json` require re-trust.

Node.js 22+ must be available.

## Workbench CLI

The six explicit operations are:

```text
node <plugin-root>/scripts/vibe.mjs workbench connect --input <json>
node <plugin-root>/scripts/vibe.mjs workbench status --input <json>
node <plugin-root>/scripts/vibe.mjs workbench sync --input <json>
node <plugin-root>/scripts/vibe.mjs workbench conflicts --input <json>
node <plugin-root>/scripts/vibe.mjs workbench resolve --input <json>
node <plugin-root>/scripts/vibe.mjs workbench disconnect --input <json>
```

`status` and `conflicts` are local read-only operations. `sync` is an explicit immediate fallback; normal work should rely on automatic sync. `resolve` accepts only `keep_remote`, `keep_local`, `merged`, `accept_delete`, or `keep_modified` with the user's exact decision.

A Key can come from `WORKBENCH_KEY` or the input JSON. Prefer the environment variable; if a JSON input is unavoidable, keep it outside `.vibe/`, use mode `0600`, and delete it after use. The CLI never prints the Key. Public networks require verified HTTPS. A configured loopback SSH tunnel can reach the remote Workbench; no local Workbench server is required.

Binding, credentials, manifest, conflicts, and recovery state are shared with OpenCode at:

```text
${OPENCODE_CONFIG_DIR:-$HOME/.config/opencode}/vibe-worklog/<root-hash>/
```

`codex-sync/` inside that directory only contains Codex project-host and session scheduling, daemon log, and the last result; it is not part of the synced project.

## Automatic-sync environment

| Variable | Default | Meaning |
|---|---:|---|
| `VIBE_WORKBENCH_SYNC_INTERVAL_MS` | `10000` | Periodic sync; `0` disables the periodic tick while keeping event triggers |
| `VIBE_WORKBENCH_DEBOUNCE_MS` | `2000` | Write debounce |
| `VIBE_WORKBENCH_PROMPT_SYNC_BUDGET_MS` | `1200` | UserPromptSubmit best-effort sync budget |

After a project hook or an explicit connection inside Codex attaches a verified host, a bound project keeps syncing even with **zero chats**. Each root has one daemon, shared by all attached hosts. Losing the last verified host stops new transfers immediately at the next check; the daemon exits after 30 seconds unless a host reattaches. Disable, uninstall and disconnect also stop it. This is not an always-on system service.

Diagnostic overrides: `VIBE_WORKBENCH_DISABLE_DAEMON=1` suppresses daemon spawning (no continuous sync; for isolated tests), and `VIBE_WORKBENCH_CODEX_BIN` selects the Codex binary used for the official plugin-state check (default `codex`). The plugin root, name and marketplace are normally derived from the installed path; `VIBE_WORKBENCH_PLUGIN_ROOT`, `VIBE_WORKBENCH_PLUGIN_NAME` and `VIBE_WORKBENCH_MARKETPLACE` are test/alternate-install overrides.

Hooks never inject planning, approval, or model context. A synchronization failure leaves local work available, uses the existing backoff, and is surfaced by `workbench status`/sync results. Authorization rejection or an archived workspace halts automatic sync rather than retrying blindly.

## Task and project operations

```text
node <plugin-root>/scripts/vibe.mjs project inspect --input <json>
node <plugin-root>/scripts/vibe.mjs project prepare-init --input <json>
node <plugin-root>/scripts/vibe.mjs project apply-init --input <json>
node <plugin-root>/scripts/vibe.mjs task start --input <json>
node <plugin-root>/scripts/vibe.mjs task get --input <json>
node <plugin-root>/scripts/vibe.mjs task transition --input <json>
node <plugin-root>/scripts/vibe.mjs task apply-review --input <json>
```

Input JSON files must stay outside the shared `.vibe/` tree. Task mutation uses the current `taskDigest`; receipts live under `$CODEX_HOME/vibe-coding/task-receipts/`. The CLI is deterministic plumbing, not a planner or runtime.

## Build and verification

From the source repository root:

```text
npm ci
npm run verify:codex
npm run typecheck:core
npm run test:core
```

`build:codex` compiles only the CLI and Hook import closures into self-contained JavaScript. The installed package contains no TypeScript, OpenCode adapter source, npm dependency, or second sync engine.

## Known limits

- The desktop UI Hook Review flow must be trusted once; a non-interactive `codex exec` silently skips untrusted Hooks. Changing `hooks/hooks.json` requires re-trust.
- A desktop restart needs a project hook (or an explicit connect inside that host) to attach the project again. Merely starting the app does not discover all previously bound directories. Closing a chat, with or without a `SessionEnd` event, does not detach its host.
- The current remote Workbench is reached through an SSH tunnel over plain HTTP; public TLS is not enabled.
- No host secure Key input channel exists, so the protected temporary JSON path remains a known limitation.
- Installed Hook and multi-session behavior are verified through the real CLI host; desktop UI close, disable/remove and re-trust remain a separate acceptance step on the installed desktop build.
- A newly created remote `engineering-dev` Workspace currently writes an older `AGENTS.md` template than this repository. The first connect can therefore report one template conflict until the server template is separately updated.
