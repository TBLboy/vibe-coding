# Vibe Coding for Codex — 0.2.5

One routing Skill, nine on-demand domain Skills, a deterministic CLI, and a plugin-owned Workbench sync worker. The plugin reuses the existing `.vibe/` memory, Task Schema, policy/state machine, evidence rules, and OpenCode Workbench binding/credentials. It does not create a second project identity, binding, or asset format.

## What changed in 0.2.5

- Workbench synchronization is now owned by the plugin worker, matching the OpenCode plugin behavior: 10-second periodic sync plus a 2-second file-change debounce.
- Codex Hooks no longer start, schedule, register sessions for, or execute project-log sync.
- The worker persists independently of chats, session records and the desktop window; disconnect, uninstall or plugin disable still stops it.

## Previous 0.2.4 behavior

- Fixed Windows Hook variable expansion and kept sync alive while a Codex host was attached.

## Previous 0.2.3 behavior

- Kept the daemon alive between chats while a verified Codex host remained attached.

## Previous 0.2.2 behavior

- Fresh authorized remote connection works before `.vibe/` exists. The first sync downloads the remote records; offline initialization remains an explicit alternative.
- The shared operation lock and daemon lock use generation-specific ownership, recover confirmed dead owners, and preserve ambiguous legacy locks rather than guessing from age. Stop both hosts and old daemons before updating both client implementations; no shared assets or binding migration is required.
- Five core engineering domains retain detailed task decomposition, architecture decisions and decision-critical technical research, repository cognition, and forward/backward change preservation. No extra specialist Skill is installed or routed.
- Strict review still needs actual successful native child execution; the CLI cannot independently attest child identity or permission isolation.

## Previous 0.2.1 behavior

- The top-level `vibe-coding` Skill is only a router. The nine domains live under `skills/vibe-coding/references/<domain>/` with their own `SKILL.md`, `agents/openai.yaml` (`allow_implicit_invocation: false`), and detail references.
- A bound project performs automatic two-way Workbench sync through one plugin-owned worker per project. The worker uses the same 10-second periodic cycle and 2-second file-change debounce as the OpenCode plugin; Codex Hooks are not part of synchronization.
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

Removing the cached plugin does not delete project `.vibe/` records or Workbench state. Install the new plugin version, then invoke Vibe once in a bound project so the plugin-owned worker can be restored.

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

After an explicit connection, a bound project has one plugin-owned worker. It performs a startup sync, then a 10-second periodic sync and a 2-second debounce after managed file changes. It does not depend on chats, Hook session records or a live desktop window. Plugin disable, uninstall and disconnect stop it. This is not an OS login service; after a reboot the next Vibe CLI invocation restores the worker.

Diagnostic overrides: `VIBE_WORKBENCH_DISABLE_DAEMON=1` suppresses daemon spawning (no continuous sync; for isolated tests), and `VIBE_WORKBENCH_CODEX_BIN` selects the Codex binary used for the official plugin-state check (default `codex`). The plugin root, name and marketplace are normally derived from the installed path; `VIBE_WORKBENCH_PLUGIN_ROOT`, `VIBE_WORKBENCH_PLUGIN_NAME` and `VIBE_WORKBENCH_MARKETPLACE` are test/alternate-install overrides.

The sync worker never injects planning, approval, or model context. A synchronization failure leaves local work available, uses the existing retry behavior, and is surfaced by `workbench status`/sync results. Authorization rejection or an archived workspace halts automatic sync rather than retrying blindly.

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

`build:codex` compiles only the CLI and plugin-worker import closures into self-contained JavaScript. The installed package contains no TypeScript, OpenCode adapter source, npm dependency, or second sync engine.

## Known limits

- The worker is independent of individual Codex chats and Hooks. A project becomes active after `connect` or any Vibe CLI invocation; after a machine reboot, the next Vibe CLI invocation restores the worker. Closing a chat does not detach the project.
- The current remote Workbench is reached through an SSH tunnel over plain HTTP; public TLS is not enabled.
- No host secure Key input channel exists, so the protected temporary JSON path remains a known limitation.
- Real-host acceptance must verify that the worker runs with all Hooks absent, survives chat close, is restored by the next Vibe CLI invocation, and stops on plugin disable or disconnect.
- A newly created remote `engineering-dev` Workspace currently writes an older `AGENTS.md` template than this repository. The first connect can therefore report one template conflict until the server template is separately updated.



