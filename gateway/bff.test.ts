import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createGateway } from './bff.ts';

const adminToken = 'admin-token-for-tests-12345678901234567890';
const password = 'test-password-1234567890';
const user = 'workbench';
const auth = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;

let upstream: Server;
let gateway: Server;
let upstreamUrl = '';
let gatewayUrl = '';
let staticDir = '';
let lastAdminAuth = '';
let lastWorkspaceAuth = '';

const listen = (server: Server): Promise<number> => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
});

before(async () => {
  upstream = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/healthz') {
      res.end(JSON.stringify({ ok: true, schemaVersion: 8, workspaceCount: 1 }));
      return;
    }
    if (req.url === '/api/workspaces/ws_test/assets/.vibe%2Fdocs%2Freport.pdf') {
      lastWorkspaceAuth = req.headers.authorization ?? '';
      const body = Buffer.alloc(2 * 1024 * 1024, 0x5a);
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-length': String(body.length),
        'content-disposition': 'inline; filename="report.pdf"',
        'etag': '"3"',
        'cache-control': 'private, max-age=0, must-revalidate',
      });
      res.end(body);
      return;
    }
    if (req.url === '/api/workspaces') {
      lastAdminAuth = req.headers.authorization ?? '';
      res.end(JSON.stringify({ workspaces: [] }));
      return;
    }
    if (req.url === '/api/workspaces/ws_test/key') {
      lastAdminAuth = req.headers.authorization ?? '';
      res.end(JSON.stringify({ key: 'workspace-key-secret' }));
      return;
    }
    if (req.url === '/api/workspaces/ws_test/changes?since=0&limit=2') {
      lastWorkspaceAuth = req.headers.authorization ?? '';
      res.end(JSON.stringify({ changes: [], nextSeq: 0, hasMore: false }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: { message: 'not found' } }));
  });
  const upstreamPort = await listen(upstream);
  upstreamUrl = `http://127.0.0.1:${upstreamPort}`;

  staticDir = await mkdtemp(join(tmpdir(), 'workbench-gateway-'));
  await mkdir(join(staticDir, 'assets'));
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>Workbench</title>');
  await writeFile(join(staticDir, 'assets', 'app.js'), 'console.log("ok")');

  gateway = createGateway({ adminToken, password, user, upstreamUrl, staticDir });
  const gatewayPort = await listen(gateway);
  gatewayUrl = `http://127.0.0.1:${gatewayPort}`;
});

after(async () => {
  await new Promise<void>((resolve) => gateway.close(() => resolve()));
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
  await rm(staticDir, { recursive: true, force: true });
});

test('serves SPA assets only after authentication', async () => {
  assert.equal((await fetch(`${gatewayUrl}/`)).status, 401);
  const page = await fetch(`${gatewayUrl}/`, { headers: { authorization: auth } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Workbench/);
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.match(page.headers.get('content-security-policy') ?? '', /img-src 'self' data: blob:/);
  const asset = await fetch(`${gatewayUrl}/assets/app.js`, { headers: { authorization: auth } });
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('cache-control') ?? '', /immutable/);
});

test('protects BFF and requires same-origin marker', async () => {
  assert.equal((await fetch(`${gatewayUrl}/bff/proxy/admin/workspaces`)).status, 401);
  assert.equal((await fetch(`${gatewayUrl}/bff/proxy/admin/workspaces`, { headers: { authorization: auth } })).status, 403);
  assert.equal((await fetch(`${gatewayUrl}/bff/proxy/admin/workspaces`, {
    headers: { authorization: auth, 'x-workbench-request': '1', origin: 'https://evil.example' },
  })).status, 403);
});

test('injects admin credentials and forwards query data', async () => {
  const response = await fetch(`${gatewayUrl}/bff/proxy/admin/workspaces`, {
    headers: { authorization: auth, 'x-workbench-request': '1' },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { workspaces: [] });
  assert.equal(lastAdminAuth, `Bearer ${adminToken}`);
});

test('looks up a workspace key and never exposes it to the browser', async () => {
  const response = await fetch(`${gatewayUrl}/bff/proxy/ws/ws_test/changes?since=0&limit=2`, {
    headers: { authorization: auth, 'x-workbench-request': '1' },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { changes: [], nextSeq: 0, hasMore: false });
  assert.equal(lastWorkspaceAuth, 'Bearer workspace-key-secret');
});

test('health endpoint is available without credentials', async () => {
  const response = await fetch(`${gatewayUrl}/bff/healthz`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: 'workbench-web', schemaVersion: 8 });
});

test('streams workspace assets with their response headers and no buffering limit', async () => {
  const response = await fetch(`${gatewayUrl}/bff/proxy/ws/ws_test/assets/.vibe%2Fdocs%2Freport.pdf`, {
    headers: { authorization: auth, 'x-workbench-request': '1' },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  assert.equal(response.headers.get('content-length'), String(2 * 1024 * 1024));
  assert.match(response.headers.get('content-disposition') ?? '', /inline; filename="report.pdf"/);
  assert.equal(response.headers.get('etag'), '"3"');
  assert.match(response.headers.get('cache-control') ?? '', /must-revalidate/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await response.arrayBuffer()).byteLength, 2 * 1024 * 1024);
  assert.equal(lastWorkspaceAuth, 'Bearer workspace-key-secret');
});

test('rejects encoded static path traversal', async () => {
  const response = await fetch(`${gatewayUrl}/%2e%2e%2f%2e%2e%2fetc%2fpasswd`, { headers: { authorization: auth } });
  assert.equal(response.status, 400);
});
