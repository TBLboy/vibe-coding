# Vibe Workbench — Neutral Engineering Record Service

This is the single API-only personal engineering record service (Node.js + SQLite schema 7). OpenCode, Codex and other authorized clients use the same workspace, Key, file/version/change-feed protocol. The server does not know or select an AI host and does not execute or control Tasks, agents, models or skills. The API has no accounts, members, team tasks or task board. An optional same-origin React console lives under `web/` and is served by the BFF under `gateway/`; it uses single-user Basic Auth at the edge. See [server guide](server/README.md) for configuration and API.

Workbench is the primary initializer. Empty creation uses the canonical engineering-dev template; explicit local initialization uses the generated companion pack; existing logs can be imported atomically via `/api/workspaces/import`. Git remains independent.

## Run locally

Node 24+ recommended. Set a strong `WORKBENCH_ADMIN_TOKEN` securely in the process environment; use a dedicated owner-only data directory and HTTPS before exposing the service publicly.

```sh
npm ci
npm run verify
npm run start:team
```

The companion plugin maintains one shared Workbench client (`runtime/workbench/` in the latest plugin tree). OpenCode and Codex own their local automatic-sync scheduling and use the same server protocol. The server never schedules or starts a local client. The server has no host-specific API, credential, workspace type or runtime dependency. Private bindings, receipts and conflict copies are device-local. Git/code are outside the sync scope.

The organization knowledge library publishes project Skills to the single shared `.agents/skills/<slug>/` directory. Codex is the primary host; current OpenCode also discovers this standard directory. Workbench stores and synchronizes selected files, never invokes a Skill or selects a host. No legacy path alias or automatic migration is provided; deploy matching client/server versions before creating project Skill records.

The template source is `server/templates/`; export the paired plugin pack with `node --experimental-strip-types scripts/export-template.ts <companion>/shared/team-contracts/templates/engineering-dev.json`. The companion's local-init test compares the actual exported bytes and installed output. Do not independently edit the generated pack.

See `docs/` for the retained V2 contracts. Historical verification/roadmap files refer to earlier versions, not proof of current production acceptance. Real desktop/model behavior and cloud deployment remain separate acceptance gates.

Current server-only hardening and release checks: [WORKBENCH-SERVER-REVIEW.md](WORKBENCH-SERVER-REVIEW.md).
## Web console and deployment

The production browser surface is the React app in `web/`, served with the same-origin BFF in `gateway/`. The BFF injects the admin credential for admin routes and the selected Workspace Key for workspace routes; neither credential is part of the frontend build.

```text
Internet -> Caddy :443 -> 127.0.0.1:8787 (BFF/static) -> 127.0.0.1:7410 (API)
```

Build and check both surfaces:

```sh
npm run verify
npm run verify:web
```

Deployment units and the TLS reverse-proxy configuration are in `deploy/`; read [deploy/README.md](deploy/README.md) before exposing the service.
