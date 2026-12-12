import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { extname, resolve, sep } from 'node:path';

export interface GatewayOptions {
  adminToken: string;
  password: string;
  user?: string;
  upstreamUrl: string;
  staticDir: string;
  logger?: (entry: { event: 'gateway_request'; method: string; route: string; status: number; durationMs: number }) => void;
}

export interface GatewayConfig {
  adminToken: string;
  password: string;
  user: string;
  upstreamUrl: string;
  staticDir: string;
  host: string;
  port: number;
}

const MAX_BODY = 32 * 1024 * 1024;
const ASSET_TIMEOUT_MS = 300_000;
const OTHER_TIMEOUT_MS = 65_000;
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

export function readGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const adminToken = env.WORKBENCH_ADMIN_TOKEN;
  const password = env.WORKBENCH_WEB_PASSWORD;
  if (!adminToken || adminToken.length < 32) throw new Error('WORKBENCH_ADMIN_TOKEN is required');
  if (!password || password.length < 6) throw new Error('WORKBENCH_WEB_PASSWORD must be at least 6 characters');
  const portText = env.GATEWAY_PORT ?? '8787';
  if (!/^(0|[1-9][0-9]*)$/u.test(portText) || Number(portText) > 65535) throw new Error('Invalid GATEWAY_PORT');
  const host = env.GATEWAY_HOST ?? '127.0.0.1';
  if (!host || /[\s\u0000-\u001f]/u.test(host)) throw new Error('Invalid GATEWAY_HOST');
  return {
    adminToken,
    password,
    user: env.WORKBENCH_WEB_USER ?? 'workbench',
    upstreamUrl: (env.WORKBENCH_UPSTREAM_URL ?? 'http://127.0.0.1:7410').replace(/\/$/u, ''),
    staticDir: resolve(env.WORKBENCH_STATIC_DIR ?? 'web/dist'),
    host,
    port: Number(portText),
  };
}

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();
const equalSecret = (actual: string, expected: string) => timingSafeEqual(digest(actual), digest(expected));

function basicPassword(req: IncomingMessage): string | null {
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Basic ')) return null;
  try {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const colon = decoded.indexOf(':');
    if (colon < 0) return null;
    return `${decoded.slice(0, colon)}\u0000${decoded.slice(colon + 1)}`;
  } catch {
    return null;
  }
}

function clientAddress(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) return forwarded.split(',')[0].trim();
  return req.socket.remoteAddress ?? 'unknown';
}

function setSecurityHeaders(res: ServerResponse): void {
  res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'");
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += bytes.length;
    if (total > MAX_BODY) throw new Error('too_large');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

function forwardHeaders(req: IncomingMessage, token: string, body: Buffer): Headers {
  const headers = new Headers({ Authorization: `Bearer ${token}`, Accept: 'application/json' });
  for (const name of ['content-type', 'if-match', 'idempotency-key']) {
    const value = req.headers[name];
    if (typeof value === 'string') headers.set(name, value);
  }
  if (body.length > 0 && !headers.has('content-type')) headers.set('Content-Type', 'application/json');
  return headers;
}

export function createGateway(options: GatewayOptions): Server {
  const user = options.user ?? 'workbench';
  const failures = new Map<string, { count: number; resetAt: number }>();
  const keyCache = new Map<string, { key: string; expiresAt: number }>();

  const authorized = (req: IncomingMessage): boolean => {
    const pair = basicPassword(req);
    if (!pair) return false;
    const split = pair.indexOf('\u0000');
    return pair.slice(0, split) === user && equalSecret(pair.slice(split + 1), options.password);
  };

  const upstreamKey = async (workspaceId: string): Promise<string> => {
    const cached = keyCache.get(workspaceId);
    if (cached && cached.expiresAt > Date.now()) return cached.key;
    const response = await fetch(`${options.upstreamUrl}/api/workspaces/${encodeURIComponent(workspaceId)}/key`, {
      headers: { Authorization: `Bearer ${options.adminToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`workspace key lookup failed: ${response.status}`);
    const body = await response.json() as { key?: unknown };
    if (typeof body.key !== 'string' || !body.key) throw new Error('workspace key lookup returned no key');
    keyCache.set(workspaceId, { key: body.key, expiresAt: Date.now() + 5 * 60_000 });
    return body.key;
  };

  const proxy = async (req: IncomingMessage, res: ServerResponse, target: string, token: string): Promise<void> => {
    const body = req.method === 'GET' || req.method === 'HEAD' ? Buffer.alloc(0) : await readBody(req);
    const response = await fetch(`${options.upstreamUrl}${target}`, {
      method: req.method,
      headers: forwardHeaders(req, token, body),
      ...(body.length ? { body: new Uint8Array(body) } : {}),
      signal: AbortSignal.timeout(OTHER_TIMEOUT_MS),
    });
    const payload = Buffer.from(await response.arrayBuffer());
    res.statusCode = response.status;
    res.setHeader('content-type', response.headers.get('content-type') ?? 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(payload);
  };

  const proxyAsset = async (req: IncomingMessage, res: ServerResponse, target: string, token: string): Promise<void> => {
    const body = req.method === 'GET' || req.method === 'HEAD' ? Buffer.alloc(0) : await readBody(req);
    const headers = new Headers({ Authorization: `Bearer ${token}`, Accept: '*/*' });
    for (const name of ['content-type', 'if-match']) {
      const value = req.headers[name];
      if (typeof value === 'string') headers.set(name, value);
    }
    if (body.length > 0 && !headers.has('content-type')) headers.set('Content-Type', 'application/json');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ASSET_TIMEOUT_MS);
    const abort = () => controller.abort();
    res.once('close', abort);
    try {
      const response = await fetch(`${options.upstreamUrl}${target}`, {
        method: req.method,
        headers,
        ...(body.length ? { body: new Uint8Array(body) } : {}),
        signal: controller.signal,
      });
      res.statusCode = response.status;
      for (const name of ['content-type', 'content-length', 'content-disposition', 'etag', 'cache-control', 'accept-ranges']) {
        const value = response.headers.get(name);
        if (value !== null) res.setHeader(name, value);
      }
      res.setHeader('x-content-type-options', 'nosniff');
      if (!res.hasHeader('cache-control')) res.setHeader('cache-control', 'no-store');
      if (req.method === 'HEAD' || !response.body) { res.end(); return; }
      await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), res);
    } finally {
      clearTimeout(timer);
      res.off('close', abort);
    }
  };

  const staticFile = async (req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: { message: 'Method not allowed' } });
      return;
    }
    let relative: string;
    try { relative = decodeURIComponent(pathname); } catch { sendJson(res, 400, { error: { message: 'Invalid path' } }); return; }
    if (relative.includes('\u0000') || relative.split('/').some((part) => part === '..')) {
      sendJson(res, 400, { error: { message: 'Invalid path' } });
      return;
    }
    let file = resolve(options.staticDir, `.${relative === '/' ? '/index.html' : relative}`);
    const index = resolve(options.staticDir, 'index.html');
    if (!file.startsWith(`${options.staticDir}${sep}`) && file !== index) {
      sendJson(res, 404, { error: { message: 'Not found' } });
      return;
    }
    try {
      if ((await stat(file)).isDirectory()) file = resolve(file, 'index.html');
    } catch {
      if (extname(relative)) { sendJson(res, 404, { error: { message: 'Not found' } }); return; }
      file = index;
    }
    try {
      const content = await readFile(file);
      const extension = extname(file).toLowerCase();
      res.writeHead(200, {
        'content-type': MIME[extension] ?? 'application/octet-stream',
        'cache-control': relative.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch {
      sendJson(res, 503, { error: { message: 'Frontend build is missing' } });
    }
  };

  return createServer(async (req, res) => {
    const started = Date.now();
    let route = 'static';
    setSecurityHeaders(res);
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/bff/healthz' && req.method === 'GET') {
        route = 'healthz';
        let schemaVersion: number | null = null;
        try {
          const upstreamHealth = await fetch(`${options.upstreamUrl}/api/healthz`, { signal: AbortSignal.timeout(4000) });
          if (upstreamHealth.ok) {
            const body = await upstreamHealth.json() as { schemaVersion?: unknown };
            if (typeof body.schemaVersion === 'number' && Number.isSafeInteger(body.schemaVersion)) schemaVersion = body.schemaVersion;
          }
        } catch { /* gateway health remains reachable when upstream is down */ }
        sendJson(res, 200, { ok: true, service: 'workbench-web', schemaVersion });
        return;
      }
      if (url.pathname === '/bff/healthz') { route = 'healthz'; sendJson(res, 405, { error: { message: 'Method not allowed' } }); return; }
      const address = clientAddress(req);
      const failure = failures.get(address);
      if (failure && failure.count >= 5 && failure.resetAt > Date.now()) {
        route = 'auth.rate_limited'; sendJson(res, 429, { error: { message: 'Too many authentication failures' } }); return;
      }
      if (!authorized(req)) {
        route = 'auth';
        const next = failure && failure.resetAt > Date.now() ? failure : { count: 0, resetAt: Date.now() + 10 * 60_000 };
        next.count += 1;
        failures.set(address, next);
        res.setHeader('WWW-Authenticate', 'Basic realm="Workbench", charset="UTF-8"');
        sendJson(res, 401, { error: { message: 'Authentication required' } });
        return;
      }
      failures.delete(address);
      if (!url.pathname.startsWith('/bff/')) { await staticFile(req, res, url.pathname); return; }
      if (!ALLOWED_METHODS.has(req.method ?? '')) { route = 'method'; sendJson(res, 405, { error: { message: 'Method not allowed' } }); return; }
      if (req.headers['x-workbench-request'] !== '1') { route = 'csrf.header'; sendJson(res, 403, { error: { message: 'Missing same-origin request header' } }); return; }
      const origin = req.headers.origin;
      if (origin) {
        let originHost = '';
        try { originHost = new URL(origin).host; } catch { /* invalid below */ }
        if (!originHost || originHost !== req.headers.host) { route = 'csrf.origin'; sendJson(res, 403, { error: { message: 'Cross-origin request rejected' } }); return; }
      }
      const fetchSite = req.headers['sec-fetch-site'];
      if (typeof fetchSite === 'string' && fetchSite !== 'same-origin' && fetchSite !== 'none') {
        route = 'csrf.site'; sendJson(res, 403, { error: { message: 'Cross-site request rejected' } }); return;
      }

      if (url.pathname.startsWith('/bff/proxy/admin/')) {
        route = 'proxy.admin';
        const rest = url.pathname.slice('/bff/proxy/admin'.length);
        if (!rest.startsWith('/')) { sendJson(res, 404, { error: { message: 'Not found' } }); return; }
        await proxy(req, res, `/api${rest}${url.search}`, options.adminToken);
        return;
      }
      const match = url.pathname.match(/^\/bff\/proxy\/ws\/([^/]+)(\/.*)?$/u);
      if (match) {
        route = 'proxy.workspace';
        const workspaceId = decodeURIComponent(match[1]);
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(workspaceId)) { sendJson(res, 400, { error: { message: 'Invalid workspace' } }); return; }
        const key = await upstreamKey(workspaceId);
        const rest = match[2] ?? '';
        if (rest.startsWith('/assets/')) {
          route = 'proxy.asset';
          await proxyAsset(req, res, `/api/workspaces/${encodeURIComponent(workspaceId)}${rest}${url.search}`, key);
          return;
        }
        await proxy(req, res, `/api/workspaces/${encodeURIComponent(workspaceId)}${rest}${url.search}`, key);
        return;
      }
      route = 'bff.not_found'; sendJson(res, 404, { error: { message: 'Not found' } });
    } catch (error) {
      const tooLarge = error instanceof Error && error.message === 'too_large';
      if (!res.headersSent) sendJson(res, tooLarge ? 413 : 502, { error: { message: tooLarge ? 'Request body is too large' : 'Upstream request failed' } });
      else res.destroy();
    } finally {
      try { options.logger?.({ event: 'gateway_request', method: req.method ?? '', route, status: res.statusCode, durationMs: Date.now() - started }); }
      catch { process.stderr.write('Gateway request logger failed\n'); }
    }
  });
}

