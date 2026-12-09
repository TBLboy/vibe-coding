# Vibe Coding for Codex — 0.1.1

One routing Skill, five on-demand engineering methods and a thin compiled JavaScript CLI over the shared Vibe Core. Existing `.vibe/`, Task Schema, policy, state machine, project memory and verification semantics remain the common contract. No background process, MCP, hooks, new project identity or alternate asset format.

## Install from the local marketplace

Extract the complete release archive to a local folder. Keep the root `.agents/plugins/marketplace.json` and `codex-plugin/` together. From a Codex installation with the local marketplace feature, use:

```text
codex plugin marketplace add <absolute-path-to-extracted-root>
codex plugin add vibe-coding@vibe-coding-local
```

Use an isolated `CODEX_HOME` for the first smoke test; open a new thread and confirm the Skill is visible. Exact availability and update behavior depend on the installed Codex version. **The desktop host installation and actual native child invocation must still be tested on the target desktop.** The package's local CLI was tested on Linux with Node 22.16.0. Windows/macOS desktop compatibility is not claimed as verified.

Node.js 22+ must be available to the host; the original development requirement remains Node >=22.6.0. The release contains compiled JS and the unchanged template. No `npm install`, TypeScript loader, source repository or `--experimental-strip-types` is necessary to run the installed CLI:

```text
node <installed-plugin>/scripts/vibe.mjs --version
node <installed-plugin>/scripts/vibe.mjs project inspect --input input.json
```

Example `input.json` (use a real authorized absolute project path; keep this input outside `.vibe/`):

```json
{"workspaceRoot":"D:/Project/example"}
```

Ask Codex explicitly to use Vibe Coding. The Skill honors fast/balanced/strict for the current task; default balanced. It does not persist Session mode or force process on ordinary work. For existing `.vibe/`, no initialization is required. Blank projects use the existing shared `engineering-dev` template only after preview and explicit approval.

## Boundaries and recovery

- Public Task records are readable from another host/device or a subdirectory. Historical evidence paths are not dereferenced on read. To finish file verification or review, use the original current execution root and fresh evidence. No cross-host active Task adoption or automatic migration.
- The CLI controls only Tasks with matching device-private ownership receipts under `$CODEX_HOME/vibe-coding/task-receipts/`. Do not reconstruct receipts or edit Task JSON to bypass ownership. On receipt/file mismatch stop and inspect. Ordinary Codex work never needs these receipts.
- The first phase is single-Task serial: digest checks detect observed conflicts but do not provide cross-process or cross-host locking. Create-only writes use a same-directory hard link to avoid clobber; filesystems/sandboxes without that support fail closed. Temporary `.tmp-*` files follow the existing sync scanner's exclusion convention. Windows/other filesystems still need target smoke testing.
- Strict uses a fresh native child with independent context, not a new read-only sandbox. The child must inspect rather than fix; main Agent binds its genuine verdict to the reviewed Task/evidence. Detected mutations invalidate review; a CLI cannot authenticate child identity, attest test execution, detect all transient writes, or provide security isolation.
- Pure non-file verification requires structured declared checks and actual result confirmation. The unchanged published Schema disallows empty file-evidence paths and empty textual checks on a pass; new pure non-file records therefore omit absent file evidence and use `nonFileChecks` plus textual checks. Historical non-file forms remain readable. No fake file evidence; do not use this for code changes. External state freshness is not locally attestable.
- Shared template version 6 and shared sync paths are unchanged, including conditional role/Session rules and existing cross-host project Skill paths. Those rules only apply when the respective host actually provides the capability. Codex does not create or manage those Session files.

## Build, verify, update and remove

For maintainers only (from the extracted source root; run sequentially, not concurrently with a release build):

```text
npm ci
npm run verify:codex
npm run typecheck:core
npm run verify
```

The full `verify` suite includes two Workbench integration cases requiring the original sibling Workbench source (see `tests/local-init.test.ts` and `tests/workbench-e2e.test.ts` for explicit overrides). Optional independent JSON Schema oracle: `python3 scripts/verify-codex-schema.py` with Python `jsonschema` installed in a development environment. It is not an installed plugin dependency. Build uses the existing pinned TypeScript compiler and emits only the CLI's import closure; there is no runtime dependency on TypeScript or npm packages.

Rebuild/update the marketplace source using the host's supported operation, check manifest and CLI version, then open a new test thread. To remove the plugin:

```text
codex plugin remove vibe-coding@vibe-coding-local
```

Removing/disabling the plugin must not delete project `.vibe/`, code, Git history or existing private receipts. User-authorized receipt cleanup can prevent continuation of previously owned Tasks; it is not part of uninstall. No global configuration changes, deployment, push or Workbench connection are performed by this package's CLI.
