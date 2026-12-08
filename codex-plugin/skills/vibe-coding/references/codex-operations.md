# Codex operations

The bundled CLI is deterministic plumbing over the existing core:

```text
node <plugin-root>/scripts/vibe.mjs project inspect --input <json>
node <plugin-root>/scripts/vibe.mjs project prepare-init --input <json>
node <plugin-root>/scripts/vibe.mjs project apply-init --input <json>
node <plugin-root>/scripts/vibe.mjs task start --input <json>
node <plugin-root>/scripts/vibe.mjs task get --input <json>
node <plugin-root>/scripts/vibe.mjs task transition --input <json>
node <plugin-root>/scripts/vibe.mjs task apply-review --input <json>
```

All inputs and outputs are UTF-8 JSON. Use `task get` immediately before a mutation and pass its `taskDigest` as `expectedTaskDigest`. Use only one Task at a time in this first version. Do not assume cross-process locking.

`<plugin-root>` is the installed plugin directory containing `.codex-plugin/plugin.json`.

Supported transition events are exactly the core events: `begin_implementation`, `begin_verification`, `invalidate_verification`, `record_decision`, `verification_passed`, `verification_failed`, `block`, `resume`, and `cancel`. Use `resume` rather than a host-specific `resume_blocked` event. Review verdicts are applied only through `task apply-review`.

The only device-private state is `$CODEX_HOME/vibe-coding/task-receipts/<memory-root-digest>/<task-id>.json`. No operation log, review file, second Task, or project lock is created.
