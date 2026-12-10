# Verification

## Release gate

Run from the branch root:

```powershell
npm ci
npm run verify
```

`verify` performs the build, TypeScript check, core tests, and Codex tests. A successful local run is necessary but not sufficient for a marketplace release; record the exact commands, versions, and any skipped tests.

## Structural checks

The release tree must satisfy all of the following:

- `.codex-plugin/plugin.json`, `skills/vibe-coding/SKILL.md`, `scripts/vibe.mjs`, and `dist/runtime/cli.js` exist at the branch root.
- No nested plugin package and no host-suffixed runtime or compiled runtime directory exists.
- `scripts/vibe.mjs --version` returns the version in `.codex-plugin/plugin.json` and `runtime/cli.ts`.
- Source, configuration, tests, and current docs contain no obsolete host runtime, old config path, or nested-package path.
- The installed copy works with only `.codex-plugin/`, `dist/`, `scripts/`, and `skills/`.

## Workbench checks

Use an isolated `CODEX_HOME` and a fresh project root. Verify:

1. `project prepare-init` then `project apply-init` creates one `.vibe/` memory root.
2. `task start`, transitions, evidence, and completion work through the CLI.
3. `workbench status` reports unbound state without creating a binding.
4. With a real Workbench server, connect, initial sync, worker sync, conflict resolution, deletion propagation, and disconnect work in that order.
5. Device-private state is created under `$CODEX_HOME/vibe-worklog/`, not inside the project or `.vibe/`.

The e2e test is skipped when no Workbench server is present. A skipped e2e is an environment limitation and must be reported as such.

## Machine and host caveat

Unit and integration tests do not prove marketplace installation, native child-review behavior, or exact Codex host permissions. Those require a clean-profile marketplace installation and a real Codex review smoke test. Preserve the command output and any skipped-boundary note in the project verification record.