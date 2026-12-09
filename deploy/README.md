# Workbench Web deployment

The browser-facing service is a same-origin React frontend plus BFF:

```text
Internet -> Caddy :443 (TLS) -> 127.0.0.1:8787 (gateway) -> 127.0.0.1:7410 (Workbench API)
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
WORKBENCH_WEB_PASSWORD=<at least 16 characters>
```

The gateway reads `WORKBENCH_ADMIN_TOKEN` from the API environment file. Neither
credential is compiled into the frontend bundle. Normal workspace requests are
authenticated by the BFF with the Workspace Key; the browser does not need to
store it.

## TLS

Caddy obtains a certificate for `49.233.90.195.sslip.io`. Port 80 is not required
because the Caddyfile disables the ACME HTTP challenge and uses TLS-ALPN-01 on
port 443. Keep port 443 open in the cloud security group.

## Verify

```sh
curl -i http://127.0.0.1:7410/api/healthz
curl -i http://127.0.0.1:8787/bff/healthz
curl -I https://49.233.90.195.sslip.io/              # 401
curl -u workbench:<password> -I https://49.233.90.195.sslip.io/
```

Also verify one authenticated workspace read and one document write/delete
round trip from the browser. Do not print environment files or credentials to
logs.
