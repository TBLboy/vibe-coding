export function parseSseBlock(block) {
    const result = {};
    let hasField = false;
    for (const rawLine of block.split(/\r?\n/u)) {
        if (!rawLine)
            continue;
        if (rawLine.startsWith(":")) {
            result.comment = rawLine.slice(1).trim();
            hasField = true;
            continue;
        }
        const colon = rawLine.indexOf(":");
        const field = colon < 0 ? rawLine : rawLine.slice(0, colon);
        let value = colon < 0 ? "" : rawLine.slice(colon + 1);
        if (value.startsWith(" "))
            value = value.slice(1);
        if (field === "event") {
            result.event = value;
            hasField = true;
        }
        else if (field === "data") {
            result.data = result.data === undefined ? value : `${result.data}\n${value}`;
            hasField = true;
        }
        else if (field === "id") {
            result.id = value;
            hasField = true;
        }
    }
    return hasField ? result : null;
}
/**
 * Zero-dependency SSE client backed by Node 22 fetch streaming.
 * Automatically degrades on 404/405/501 (unsupported), halts on 401/403/410,
 * and reconnects with bounded exponential backoff on transient failures.
 */
export class WorkspaceSseClient {
    options;
    fetchImpl;
    backoffBaseMs;
    backoffMaxMs;
    status = "idle";
    closed = false;
    attempt = 0;
    abortController = null;
    reconnectTimer = null;
    constructor(options) {
        this.options = options;
        this.fetchImpl = options.fetchImpl ?? fetch;
        this.backoffBaseMs = Math.max(50, options.backoffBaseMs ?? 1_000);
        this.backoffMaxMs = Math.max(this.backoffBaseMs, options.backoffMaxMs ?? 30_000);
    }
    get currentStatus() {
        return this.status;
    }
    start() {
        if (this.closed || this.status === "connecting" || this.status === "connected")
            return;
        this.connect();
    }
    close() {
        this.closed = true;
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.abortController?.abort();
        this.abortController = null;
        this.setStatus("closed");
    }
    setStatus(next, detail) {
        if (this.status === next && !detail)
            return;
        this.status = next;
        try {
            this.options.onStatus?.(next, detail);
        }
        catch { /* status listeners must not crash SSE loop */ }
    }
    scheduleReconnect(detail) {
        if (this.closed || this.status === "unsupported" || this.status === "halted")
            return;
        const delay = Math.min(this.backoffMaxMs, this.backoffBaseMs * 2 ** Math.min(this.attempt, 8));
        this.attempt += 1;
        this.setStatus("reconnecting", `${detail}; retry in ${delay}ms`);
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (!this.closed)
                this.connect();
        }, delay);
        this.reconnectTimer.unref();
    }
    connect() {
        if (this.closed)
            return;
        this.abortController?.abort();
        const controller = new AbortController();
        this.abortController = controller;
        this.setStatus(this.attempt === 0 ? "connecting" : "reconnecting");
        const since = Math.max(0, Math.floor(this.options.getCursor()));
        const url = `${this.options.serverUrl}/api/workspaces/${encodeURIComponent(this.options.workspaceId)}/events?since=${since}`;
        void (async () => {
            try {
                const response = await this.fetchImpl(url, {
                    method: "GET",
                    redirect: "error",
                    signal: controller.signal,
                    headers: {
                        authorization: `Bearer ${this.options.token}`,
                        accept: "text/event-stream",
                    },
                });
                if (this.closed || controller.signal.aborted)
                    return;
                if (response.status === 404 || response.status === 405 || response.status === 501) {
                    this.setStatus("unsupported", `http_${response.status}`);
                    return;
                }
                if (response.status === 401 || response.status === 403 || response.status === 410) {
                    this.setStatus("halted", response.status === 410 ? "workspace_archived" : "authentication_required");
                    return;
                }
                if (!response.ok || !response.body) {
                    this.scheduleReconnect(`http_${response.status}`);
                    return;
                }
                const contentType = response.headers.get("content-type") ?? "";
                if (!/text\/event-stream/iu.test(contentType)) {
                    this.setStatus("unsupported", "unexpected_content_type");
                    return;
                }
                this.attempt = 0;
                this.setStatus("connected");
                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                let buffer = "";
                while (!this.closed && !controller.signal.aborted) {
                    const { done, value } = await reader.read();
                    if (done)
                        break;
                    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/gu, "\n");
                    for (;;) {
                        const boundary = buffer.indexOf("\n\n");
                        if (boundary < 0)
                            break;
                        const block = buffer.slice(0, boundary);
                        buffer = buffer.slice(boundary + 2);
                        this.dispatchBlock(block);
                        if (this.closed || this.status === "halted") {
                            await reader.cancel().catch(() => { });
                            return;
                        }
                    }
                }
                if (!this.closed && this.status !== "halted" && this.status !== "unsupported") {
                    this.scheduleReconnect("stream_ended");
                }
            }
            catch (error) {
                if (this.closed || controller.signal.aborted)
                    return;
                this.scheduleReconnect(error instanceof Error ? error.message : "network_error");
            }
        })();
    }
    dispatchBlock(block) {
        const parsed = parseSseBlock(block);
        if (!parsed || !parsed.event || !parsed.data)
            return;
        try {
            const payload = JSON.parse(parsed.data);
            if (parsed.event === "ready") {
                const headSeq = typeof payload.headSeq === "number" ? payload.headSeq : 0;
                const since = typeof payload.since === "number" ? payload.since : 0;
                this.options.onEvent({
                    type: "ready",
                    workspaceId: String(payload.workspaceId ?? this.options.workspaceId),
                    headSeq,
                    assetHeadSeq: typeof payload.assetHeadSeq === "number" ? payload.assetHeadSeq : 0,
                    since,
                    resetRequired: payload.resetRequired === true,
                });
            }
            else if (parsed.event === "change") {
                if (typeof payload.seq !== "number" || typeof payload.path !== "string" || typeof payload.version !== "number")
                    return;
                const op = payload.op === "delete" ? "delete" : "upsert";
                this.options.onEvent({
                    type: "change",
                    seq: payload.seq,
                    path: payload.path,
                    op,
                    version: payload.version,
                    ...(typeof payload.originClientId === "string" ? { originClientId: payload.originClientId } : {}),
                });
            }
            else if (parsed.event === "asset_change") {
                if (typeof payload.seq !== "number" || typeof payload.path !== "string" || typeof payload.version !== "number")
                    return;
                const op = payload.op === "delete" ? "delete" : "upsert";
                this.options.onEvent({
                    type: "asset_change",
                    seq: payload.seq,
                    path: payload.path,
                    op,
                    version: payload.version,
                    ...(typeof payload.hash === "string" ? { hash: payload.hash } : {}),
                    ...(typeof payload.size === "number" ? { size: payload.size } : {}),
                    ...(typeof payload.mediaType === "string" ? { mediaType: payload.mediaType } : {}),
                    ...(typeof payload.originClientId === "string" ? { originClientId: payload.originClientId } : {}),
                });
            }
            else if (parsed.event === "archived") {
                this.setStatus("halted", "workspace_archived");
                this.options.onEvent({
                    type: "archived",
                    workspaceId: String(payload.workspaceId ?? this.options.workspaceId),
                });
            }
        }
        catch {
            // Ignore malformed JSON frames; low-frequency reconciliation guarantees convergence.
        }
    }
}
