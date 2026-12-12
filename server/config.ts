import { dirname, join, resolve } from "node:path";
import { DEFAULT_ASSET_QUOTA_BYTES, MAX_ASSET_BYTES } from "../shared/team-contracts/limits.ts";

const DEFAULT_ASSET_TIMEOUT_MS = 300000;

export interface TeamConfig {
  host: string;
  port: number;
  dbPath: string;
  blobRoot: string;
  assetMaxBytes: number;
  assetQuotaBytes: number;
  assetTimeoutMs: number;
  tls?: { cert: string; key: string };
}
export function readConfig(env: NodeJS.ProcessEnv = process.env): TeamConfig {
  const host = env.TEAM_HOST ?? "127.0.0.1", rawPort = env.TEAM_PORT ?? "7410";
  if (!host || /[\s\u0000-\u001f]/u.test(host)) throw new Error("Invalid TEAM_HOST");
  if (!/^(0|[1-9][0-9]*)$/u.test(rawPort) || Number(rawPort) > 65535) throw new Error("Invalid TEAM_PORT");
  const rawQuota = env.TEAM_ASSET_QUOTA_BYTES ?? String(DEFAULT_ASSET_QUOTA_BYTES);
  if (!/^[1-9][0-9]*$/u.test(rawQuota) || !Number.isSafeInteger(Number(rawQuota))) throw new Error("Invalid TEAM_ASSET_QUOTA_BYTES");
  const dbPath = resolve(env.TEAM_DB_PATH ?? "team-data/workspace.sqlite");
  const rawBlobPath = env.TEAM_BLOB_PATH;
  if (rawBlobPath !== undefined && (!rawBlobPath.trim() || /[\u0000-\u001f]/u.test(rawBlobPath))) throw new Error("Invalid TEAM_BLOB_PATH");
  const blobRoot = resolve(rawBlobPath ?? join(dirname(dbPath), "blobs"));
  const rawMax = env.TEAM_ASSET_MAX_BYTES ?? String(MAX_ASSET_BYTES);
  if (!/^[1-9][0-9]*$/u.test(rawMax) || !Number.isSafeInteger(Number(rawMax)) || Number(rawMax) > MAX_ASSET_BYTES) throw new Error("Invalid TEAM_ASSET_MAX_BYTES");
  const rawTimeout = env.TEAM_ASSET_TIMEOUT_MS ?? String(DEFAULT_ASSET_TIMEOUT_MS);
  if (!/^[1-9][0-9]*$/u.test(rawTimeout) || !Number.isSafeInteger(Number(rawTimeout)) || Number(rawTimeout) < 60000 || Number(rawTimeout) > 900000) throw new Error("Invalid TEAM_ASSET_TIMEOUT_MS");
  const cert = env.TEAM_TLS_CERT, key = env.TEAM_TLS_KEY;
  // Both or neither: a half-configured listener would silently downgrade to plain HTTP.
  if ((cert === undefined) !== (key === undefined)) throw new Error("Invalid TEAM_TLS_CERT/TEAM_TLS_KEY: set both or neither");
  return {
    host,
    port: Number(rawPort),
    dbPath,
    blobRoot,
    assetMaxBytes: Number(rawMax),
    assetQuotaBytes: Number(rawQuota),
    assetTimeoutMs: Number(rawTimeout),
    ...(cert && key ? { tls: { cert, key } } : {}),
  };
}
