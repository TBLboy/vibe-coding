# Workbench server (single-user worklog sync)

Pure API server. It keeps one authoritative `AGENTS.md` plus a full `.vibe/` per workspace; any authorized client binds a project root with a workspace Key and syncs both ways. Both supported Vibe Coding hosts use the same client logic and protocol; the server never dispatches Agents, modifies Task semantics or assumes a host identity. The API server has no web UI; an optional same-origin React console and BFF live outside this server under ../web and ../gateway. There are no accounts, no members and no task board. Use Node 24+ (SQLite APIs). No runtime package dependencies.

## Run

Run `npm run start:team`. Configuration is read only from the server process environment.

| Variable | Meaning |
|---|---|
| `WORKBENCH_ADMIN_TOKEN` | Required, at least 32 characters. Static admin credential; startup fails without it. Never printed |
| `TEAM_HOST` | Default `127.0.0.1`; expose outside loopback only behind TLS |
| `TEAM_PORT` | Default `7410`; `0` picks a temporary port for tests |
| `TEAM_DB_PATH` | Default `team-data/workspace.sqlite` |
| `TEAM_TLS_CERT`, `TEAM_TLS_KEY` | Optional PEM paths; set both for HTTPS or neither for HTTP |

The startup line reports `adminToken: configured`. The data directory must be owner-only on Unix. Use a consistent SQLite backup (`VACUUM INTO` or online backup) and verify restore. Never copy a live WAL database as independent files.

## Credentials

- Admin: `Authorization: Bearer <WORKBENCH_ADMIN_TOKEN>`, valid on admin routes only.
- Key: `Authorization: Bearer <workspace Key>`, valid for its own workspace only. A Key on an admin route returns 403.
- The current Key and its hash are stored. The hash authenticates workspace requests; the current Key is returned on creation and through the admin-only `GET /api/workspaces/{id}/key` route. Keys never appear in request logs.

## API

Admin routes:

- `POST /api/workspaces` with `{name, orgNodeId, type?}` creates a workspace (default type `engineering-dev`), writes the type template files and returns `{workspace, key}`. `orgNodeId` is required and must identify an existing organization node. Unknown type: 422 `unsupported_type`.
- `POST /api/workspaces/import` with `{name,type,files:[{path,content}]}` creates a workspace and Key atomically, using exactly the supplied files; AGENTS.md and .vibe/progress.md required. 32 MiB encoded body, 1 MiB per file. No automatic retry on unknown result.
- `GET /api/workspaces`, `GET /api/workspaces/{id}`, `PATCH /api/workspaces/{id}` (rename and/or set `orgNodeId` to an existing node or `null`), `DELETE /api/workspaces/{id}?confirm=archive_workspace` (archive: data kept, Key stops working).
- `GET /api/workspaces/{id}/key` returns the current Key and requires the admin credential; archived workspaces return 404.

Key routes:

- `POST /api/connect` validates the Key and returns the workspace.
- `GET /api/workspaces/{id}/changes?since=0&limit=200` replays the change feed with no sequence gaps (includes tombstones).
- `GET/PUT/DELETE /api/workspaces/{id}/documents/{path}`. Mutations require `If-Match` (new path `0`); PUT body is `{content}` (UTF-8, at most 1 MiB). Conflicts return 409 with `currentVersion` and `currentHash`.
- Valid paths: `AGENTS.md`, anything under `.vibe/` except the device-private `.vibe/.sync/`, or paths with the exact `.agents/skills/` prefix; unsafe/colliding cross-platform paths are rejected. The `.vibe/.sync/` device-private check is case-insensitive. Document PUT JSON is capped at 7 MiB; normal requests remain 2 MiB.
- An archived workspace answers 410 `workspace_archived`. Workspace Key authorization is checked before body buffering and again after body receipt on body-bearing Key routes; writes are revalidated within the transaction before any idempotency replay or mutation.

Health: `GET /api/healthz`. Request logs contain route, status and timing only, never bodies, headers or credentials.

## Storage

- Each document keeps one current version plus its latest 20 versions as an internal safety net. Tombstones are kept permanently.
- A change-feed cursor that lags behind pruned versions still reads a gapless feed: pruned upserts are coalesced into the current state, or reported as deletes when the document is deleted now.
- Current schema version is 7. The historical v5 migration removed the team model (accounts, members, tokens, tasks, presence); later schema versions retain the organization knowledge library. Optional `Idempotency-Key` on document writes is workspace-scoped.

## Neutral boundary

No host/version discriminator, extra endpoint, new database or migration is needed for Codex. Existing organization knowledge selection, source tracking, import/archive, versions and conflict semantics remain unchanged. The canonical `.agents/skills/` path is the sole project Skill publishing path, not an execution instruction. The former `.opencode/skill/` path is no longer accepted. Deploy matching clients and server before creating project Skill records; existing records at the former path require an explicit separate data review, not an automatic migration. The server does not accept host-private Task receipts or promote remote evidence to local execution authority. Clients must keep credentials and private sync state outside public project records; the server stores valid document text and cannot infer whether arbitrary text contains sensitive data.
