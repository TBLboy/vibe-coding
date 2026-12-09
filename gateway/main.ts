import { pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';
import { createGateway, readGatewayConfig } from './bff.ts';

export async function main(): Promise<void> {
  const config = readGatewayConfig();
  const server = createGateway({
    adminToken: config.adminToken,
    password: config.password,
    user: config.user,
    upstreamUrl: config.upstreamUrl,
    staticDir: config.staticDir,
    logger: (entry) => process.stdout.write(JSON.stringify(entry) + '\n'),
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  });
  process.stdout.write(JSON.stringify({
    event: 'gateway_listening',
    host: config.host,
    port: (server.address() as AddressInfo).port,
    upstream: config.upstreamUrl,
    staticDir: config.staticDir,
    user: config.user,
    password: 'configured',
    adminToken: 'configured',
  }) + '\n');
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    server.close((error) => { if (error) process.exitCode = 1; });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : '';
    if (/^(WORKBENCH_|GATEWAY_|Invalid )/u.test(message)) process.stderr.write(`${message}\n`);
    else process.stderr.write('Workbench web gateway failed to start\n');
    process.exitCode = 1;
  });
}
