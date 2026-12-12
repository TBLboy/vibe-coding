# Workbench Web deployment

The browser-facing service is a same-origin React frontend plus BFF:

```text
Internet -> Caddy :443 (TLS) -> 127.0.0.1:8787 (gateway) -> 127.0.0.1:7410 (Workbench API)
Legacy machine clients -> Caddy :8443 (plain HTTP) -> 127.0.0.1:7410
```

The Workbench API and gateway must stay on loopback. Caddy is the only public listener.

## Build

```sh
npm ci
npm --prefix web ci
npm run verify
npm run verify:web
```

`web/dist` is produced by the web build and served by `gateway/main.ts`.

## Server files

- API unit: `deploy/workbench.service`
- Web gateway unit: `deploy/workbench-web.service`
- TLS reverse proxy: `deploy/Caddyfile`, `deploy/caddy.service`
- Admin credential source: `/home/ubuntu/vibe-data/workbench.env`
- Browser password source: `/home/ubuntu/vibe-data/workbench-web.env`

`workbench-web.env` is owner-only and contains:

```dotenv
WORKBENCH_WEB_USER=workbench
WORKBENCH_WEB_PASSWORD=<at least 6 characters; use a strong value>
```

The gateway reads `WORKBENCH_ADMIN_TOKEN` from the API environment file. Neither
credential is compiled into the frontend bundle. Normal workspace requests are
authenticated by the BFF with the Workspace Key; the browser does not need to
store it.

## TLS

Caddy obtains a short-lived (6-day) Let's Encrypt certificate for the IP literal
`49.233.90.195`, renewed automatically via ARI. Because browsers omit SNI for IP
hosts, the Caddyfile sets `default_sni 49.233.90.195`. Port 80 redirects to
HTTPS and answers the ACME HTTP-01 challenge; keep ports 80 and 443 open in the
cloud security group. A TLS-ALPN challenge is disabled for the short-lived
profile.

## Verify

```sh
curl -i http://127.0.0.1:7410/api/healthz
curl -i http://127.0.0.1:8787/bff/healthz
curl -I https://49.233.90.195/              # 401
curl -u workbench:<password> -I https://49.233.90.195/
```

Also verify one authenticated workspace read and one document write/delete
round trip from the browser. Verify one binary asset through the BFF: upload a
small PDF, confirm inline/attachment headers and a byte-identical download, then
delete it and confirm the tombstone. Do not print environment files or
credentials to logs.
