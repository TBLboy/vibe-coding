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

## Inputs and evidence

- `project inspect`: `{ "workspaceRoot": "<absolute authorized directory>" }`. The memory root may differ from the code execution root. Inspect the returned paths; a discovered root is not permission. For new blank initialization use `project prepare-init` and `project apply-init` with the returned root-bound `previewToken` and explicit `userApproved: true`. Never overwrite an existing template or stable rule. Use the exact shared template; conditional host-specific template rules do not grant unavailable tools.
- `task start`: `workspaceRoot`, `task` with optional `id`, `title`, `goal`, `doneWhen` (unique nonempty strings), `policy` and optional `engineeringRisk`. Strict requires acceptance. `task get`: `workspaceRoot`, `taskId`. Historical evidence is displayed as recorded, not inspected on the old machine. `ownership: external/corrupt` is read-only; do not adopt, recreate receipts or force edits. Use the recorded execution root for freshness-sensitive transitions, even if the Task was read from a subdirectory. If a file/receipt mismatch is reported, stop and inspect; no automatic overwrite or adoption.
- `task transition`: `workspaceRoot`, `taskId`, `expectedTaskDigest`, `event` using existing state-machine fields. `begin_implementation` may include `risk`; `record_decision` uses `decision`; `block`/`cancel` use `reason`; `resume` may include `phase`, `decision` and `nextAction` when permitted. A decision invalidating verification must return to implementation. `invalidate_verification` invalidates prior checks/review; never use it to hide history or rewrite agreed acceptance.
- Before final file checks, `begin_verification` with `scope: { "kind": "files", "dependencies": [...], "targets": [...], "exclusions": [...] }` as applicable and `evidence: { "paths": ["relative/file"] }`. CLI recomputes the existing fingerprint; do not submit an invented digest. `mixed` also needs declared `nonFileChecks`. A pure `non_file` scope with no file paths must declare actual structured non-file checks before execution; final results must match declared name/target/revision. Existing JSON Schema requires nonempty paths if file evidence is present; do not invent a placeholder file. Pure non-file Tasks omit file evidence when none exists, use `nonFileChecks`, and retain textual `checks` (derived from submitted results if omitted). Reconfirm the actual external revision/target; CLI cannot attest external observations. No use of this mode to avoid file evidence for code changes.
- `verification_passed`: actual `summary`, `checks` and `limitations`; `status: "not_applicable"` requires `notApplicableReason`; submit matching `nonFileChecks` when planned. `verification_failed`: actual `summary`, `checks`, `limitations` and optional non-file results. Do not submit a pass without execution/inspection. On stale evidence reverify from implement, do not recycle the previous verdict.
- `task apply-review`: `workspaceRoot`, `taskId`, `expectedTaskDigest`, actual `reviewerAgentId`, `reviewedTaskDigest`, `reviewedEvidenceDigest` and `review: {verdict, findings, requiresUserDecision}` from the successful native child. Use the digests captured at launch; never rewrite them from a later `get`. Reject failed/incomplete child output, detected modifications and mismatch. No tool-level read-only restriction is assumed; duties remain review-only. A `go` has no findings; non-go has actionable findings. Main Agent owns repair and fresh validation. CLI cannot authenticate the child ID or verify that a command was actually run; preserve native evidence and report limitations.

Keep input JSON outside the shared asset tree. The installed CLI is compiled JavaScript and needs no TypeScript loader; Node.js 22+ must be available (tested with 22.16.0). Never install tools or change global configuration automatically. Do not run simultaneous mutations of the same Task; digest checks are not cross-process locking. File creation refuses overwrite atomically on filesystems supporting same-directory hard links; unsupported filesystems fail rather than clobber. The public Task Schema and template are unchanged.
