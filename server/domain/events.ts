import type { ServerResponse } from "node:http";

export interface WorkspaceChangeEvent {
  seq: number;
  path: string;
  op: "upsert" | "delete";
  version: number;
  originClientId?: string | null;
}

export interface WorkspaceAssetChangeEvent {
  seq: number;
  path: string;
  op: "upsert" | "delete";
  version: number;
  hash?: string;
  size?: number;
  mediaType?: string;
  originClientId?: string | null;
}

export interface SubscribeOptions {
  headSeq: number;
  assetHeadSeq: number;
  since: number;
  heartbeatMs?: number;
}

interface Subscriber {
  res: ServerResponse;
  heartbeat: ReturnType<typeof setInterval>;
}

const DEFAULT_HEARTBEAT_MS = 25_000;
const MAX_SUBSCRIBERS_PER_WORKSPACE = 64;
const MAX_TOTAL_SUBSCRIBERS = 512;

function formatSse(event: string, data: unknown, id?: number): string {
  const lines: string[] = [];
  if (id !== undefined) lines.push(`id: ${id}`);
  lines.push(`event: ${event}`);
  lines.push(`data: ${JSON.stringify(data)}`);
  return `${lines.join("\n")}\n\n`;
}

/**
 * Lightweight in-memory SSE event bus per workspace.
 * SQLite remains the single source of truth; SSE only signals clients to pull
 * incremental changes via /changes?since=<cursor>.
 */
export class WorkspaceEventBus {
  private readonly subscribers = new Map<string, Set<Subscriber>>();
  private total = 0;
  private closed = false;

  subscriberCount(workspaceId?: string): number {
    if (workspaceId === undefined) return this.total;
    return this.subscribers.get(workspaceId)?.size ?? 0;
  }

  subscribe(workspaceId: string, res: ServerResponse, options: SubscribeOptions): boolean {
    if (this.closed) return false;
    const existing = this.subscribers.get(workspaceId);
    if (this.total >= MAX_TOTAL_SUBSCRIBERS || (existing?.size ?? 0) >= MAX_SUBSCRIBERS_PER_WORKSPACE) {
      return false;
    }
    res.setTimeout(0);
    res.socket?.setKeepAlive(true, 15_000);
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "connection": "keep-alive",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });
    res.flushHeaders?.();

    const set = existing ?? new Set<Subscriber>();
    if (!existing) this.subscribers.set(workspaceId, set);

    const heartbeatMs = Math.max(1_000, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
    const subscriber: Subscriber = {
      res,
      heartbeat: setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          cleanup();
          return;
        }
        try { res.write(": ping\n\n"); }
        catch { cleanup(); }
      }, heartbeatMs),
    };
    subscriber.heartbeat.unref();

    const cleanup = (): void => {
      clearInterval(subscriber.heartbeat);
      if (set.delete(subscriber)) {
        this.total = Math.max(0, this.total - 1);
        if (set.size === 0) this.subscribers.delete(workspaceId);
      }
    };

    set.add(subscriber);
    this.total += 1;
    res.once("close", cleanup);
    res.once("error", cleanup);

    try {
      res.write(formatSse("ready", {
        workspaceId,
        headSeq: options.headSeq,
        assetHeadSeq: options.assetHeadSeq,
        since: options.since,
        resetRequired: options.since > options.headSeq,
      }, options.headSeq));
    } catch {
      cleanup();
      return false;
    }
    return true;
  }

  publishChange(workspaceId: string, event: WorkspaceChangeEvent): void {
    const set = this.subscribers.get(workspaceId);
    if (!set || set.size === 0) return;
    const payload = formatSse("change", {
      seq: event.seq,
      path: event.path,
      op: event.op,
      version: event.version,
      ...(event.originClientId ? { originClientId: event.originClientId } : {}),
    }, event.seq);
    for (const subscriber of [...set]) {
      if (subscriber.res.writableEnded || subscriber.res.destroyed) continue;
      try { subscriber.res.write(payload); }
      catch { subscriber.res.destroy(); }
    }
  }

  publishAssetChange(workspaceId: string, event: WorkspaceAssetChangeEvent): void {
    const set = this.subscribers.get(workspaceId);
    if (!set || set.size === 0) return;
    const payload = formatSse("asset_change", {
      seq: event.seq,
      path: event.path,
      op: event.op,
      version: event.version,
      ...(event.op === "upsert" ? { hash: event.hash, size: event.size, mediaType: event.mediaType } : {}),
      ...(event.originClientId ? { originClientId: event.originClientId } : {}),
    }, event.seq);
    for (const subscriber of [...set]) {
      if (subscriber.res.writableEnded || subscriber.res.destroyed) continue;
      try { subscriber.res.write(payload); }
      catch { subscriber.res.destroy(); }
    }
  }

  publishArchived(workspaceId: string): void {
    const set = this.subscribers.get(workspaceId);
    if (!set || set.size === 0) return;
    const payload = formatSse("archived", { workspaceId });
    for (const subscriber of [...set]) {
      clearInterval(subscriber.heartbeat);
      if (!subscriber.res.writableEnded && !subscriber.res.destroyed) {
        try {
          subscriber.res.write(payload);
          subscriber.res.end();
        } catch {
          subscriber.res.destroy();
        }
      }
      if (set.delete(subscriber)) this.total = Math.max(0, this.total - 1);
    }
    if (set.size === 0) this.subscribers.delete(workspaceId);
  }

  closeAll(): void {
    this.closed = true;
    for (const [workspaceId, set] of [...this.subscribers.entries()]) {
      for (const subscriber of [...set]) {
        clearInterval(subscriber.heartbeat);
        if (!subscriber.res.writableEnded && !subscriber.res.destroyed) {
          try { subscriber.res.end(); }
          catch { subscriber.res.destroy(); }
        }
      }
      set.clear();
      this.subscribers.delete(workspaceId);
    }
    this.total = 0;
  }
}
