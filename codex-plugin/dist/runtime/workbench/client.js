import { MAX_BODY, MAX_DOCUMENT_BODY, MAX_IMPORT_BODY } from "../../shared/team-contracts/limits.js";
export class TeamError extends Error {
    code;
    status;
    details;
    constructor(code, status = 0, details) { super(code); this.code = code; this.status = status; this.details = details; }
}
export function object(value) {
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new TeamError("invalid_response");
    return value;
}
export class TeamClient {
    serverUrl;
    token;
    constructor(serverUrl, token) { this.serverUrl = serverUrl; this.token = token; }
    async request(path, method = "GET", body, headers = {}, deadline = Date.now() + 10000, signal) {
        if (deadline <= Date.now() || signal?.aborted)
            throw new TeamError("budget_exhausted");
        const encoded = body === undefined ? undefined : JSON.stringify(body);
        if (encoded !== undefined && Buffer.byteLength(encoded) > (path === "/workspaces/import" && method === "POST" ? MAX_IMPORT_BODY : method === "PUT" && /^\/workspaces\/[^/]+\/documents\/.+/u.test(path) ? MAX_DOCUMENT_BODY : MAX_BODY))
            throw new TeamError("request_too_large");
        const controller = new AbortController(), abort = () => controller.abort();
        signal?.addEventListener("abort", abort, { once: true });
        const timer = setTimeout(abort, Math.max(1, deadline - Date.now()));
        try {
            const response = await fetch(`${this.serverUrl}/api${path}`, { method, redirect: "error", signal: controller.signal,
                headers: { authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
                ...(encoded === undefined ? {} : { body: encoded }) });
            let bytes = 0;
            const chunks = [];
            if (response.body) {
                for await (const chunk of response.body) {
                    bytes += chunk.byteLength;
                    if (bytes > 9 * 1024 * 1024) {
                        controller.abort();
                        throw new TeamError("response_too_large");
                    }
                    chunks.push(chunk);
                }
            }
            if (response.status === 401 || response.status === 403)
                throw new TeamError("authentication_required", response.status);
            let data;
            try {
                data = object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))));
            }
            catch {
                if (!response.ok)
                    throw new TeamError(`http_${response.status}`, response.status);
                throw new TeamError("invalid_response");
            }
            if (!response.ok) {
                const status = response.status;
                throw new TeamError(status === 401 || status === 403 ? "authentication_required" : status === 409 ? "conflict" : `http_${status}`, status, data.error?.details);
            }
            return data;
        }
        catch (error) {
            if (error instanceof TeamError)
                throw error;
            throw new TeamError(controller.signal.aborted ? "budget_exhausted" : "network_unavailable");
        }
        finally {
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
        }
    }
}
