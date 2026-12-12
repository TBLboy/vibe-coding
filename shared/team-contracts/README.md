# Shared team contracts

Protocol files used by the headless Workbench server and the Codex plugin. They define the path layout, the local binding record, the file manifest and the change-feed and asset-change-feed messages, so both components read and write the same formats.

| File | Contract |
|---|---|
| `layout.ts` | Canonical project paths: `AGENTS.md`, `.vibe/` excluding `.vibe/.sync/`, and `.agents/skills/`; cross-platform path validation |
| `binding.ts` | Directory-to-workspace binding record and its single-binding check |
| `manifest.ts` | Local file manifest, content hashing and local-change classification |
| `change-feed.ts` | Change messages the server returns for incremental sync |
| `asset-change-feed.ts` | Asset change messages for `.vibe/docs/` attachments, including hash, size and media type |

## One shared copy

The Workbench server and the Codex plugin carry this contract byte-for-byte. There is no submodule and no package. Keep it free of server, SQLite, HTTP and runtime-specific code. Preserve the neutral `templates/` directory when synchronizing individual contract files.

Drift guard:

- `SHA256SUMS` lists every contract file and its test. Line endings are normalized before hashing.
- `contracts-sync.test.ts` fails when a file differs from the list or when a `.ts` file is not listed. It runs in `npm run test:core`.
- When this directory is vendored elsewhere, compare it with the canonical copy before release.

## Changing a contract

1. Make the change as one focused commit and run the relevant tests.
2. Regenerate the list: `cd shared/team-contracts && shasum -a 256 asset-change-feed.test.ts asset-change-feed.ts binding.test.ts binding.ts change-feed.test.ts change-feed.ts layout.ts limits.ts manifest.test.ts manifest.ts > SHA256SUMS` (add any new file to the command).
3. Apply the same change to every vendored copy and rerun its contract tests.