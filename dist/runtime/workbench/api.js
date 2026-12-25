import { realpath, stat } from "node:fs/promises";
import { VibeCliError, errorMessage } from "../errors.js";
import { clearDeviceBinding, loadDeviceBinding, migrateLegacyState, stateDir, withStateLock, boundStateDir } from "./device-state.js";
import { loadBinding, loadCredentials, connectWorkspace } from "./binding.js";
import { TeamMirror } from "./mirror.js";
import { TeamError } from "./client.js";
import { listConflicts } from "./conflicts.js";
import { buildIdentity } from "../build-info.js";
import { beginDisconnect, clearDisconnect, endDisconnect, resolveProjectRoot } from "./paths.js";
import { ensureClientId, loadRegistry, registerWorkspace, unregisterWorkspace } from "./registry.js";
import { inspectSyncService, installSyncService, uninstallSyncService } from "./service.js";
import { inspectHookTrust } from "./hook-trust.js";
import { freshHeartbeat, readSyncdState, stopSyncd, syncdProcessAlive } from "./syncd.js";
import { normalizeAssetSummary, readDaemonState, readLastResult, writeLastResult } from "./status.js";
const RESOLUTIONS = ["keep_remote", "keep_local", "merged", "accept_delete", "keep_modified"];
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const DEFAULT_CONNECT_BUDGET_MS = 120_000;
const DEFAULT_SYNC_BUDGET_MS = 120_000;
const DEFAULT_ASSET_BUDGET_MS = 300_000;
const DEFAULT_RESOLVE_BUDGET_MS = 60_000;
const BUDGET_ENV = {
    connect: "VIBE_WORKBENCH_CONNECT_BUDGET_MS",
    sync: "VIBE_WORKBENCH_SYNC_BUDGET_MS",
    resolve: "VIBE_WORKBENCH_RESOLVE_BUDGET_MS",
    asset: "VIBE_ASSET_BUDGET_MS",
};
function positiveBudget(value, label) {
    const parsed = typeof value === "string" && /^[0-9]+$/u.test(value.trim()) ? Number(value) : value;
    if (typeof parsed !== "number" || !Number.isSafeInteger(parsed) || parsed < 1 || parsed > 3_600_000) {
        throw new VibeCliError("INVALID_INPUT", `${label} must be an integer from 1 to 3600000`);
    }
    return parsed;
}
function operationBudget(input, operation, fallback) {
    const configured = input.budgetMs ?? process.env[BUDGET_ENV[operation]];
    return configured === undefined || configured === "" ? fallback : positiveBudget(configured, "budgetMs");
}
function assetBudget(input, fallback = DEFAULT_ASSET_BUDGET_MS) {
    const configured = input.assetBudgetMs ?? process.env[BUDGET_ENV.asset];
    return configured === undefined || configured === "" ? fallback : positiveBudget(configured, "assetBudgetMs");
}
async function canonicalRoot(value) {
    if (typeof value !== "string" || !value.trim())
        throw new VibeCliError("INVALID_INPUT", "workspaceRoot is required");
    let root;
    try {
        root = await realpath(value);
        if (!(await stat(root)).isDirectory())
            throw new Error("not directory");
    }
    catch {
        throw new VibeCliError("PROJECT_NOT_FOUND", "workspaceRoot does not exist");
    }
    const memoryRoot = await resolveProjectRoot(root, true);
    return memoryRoot ?? root;
}
function asSummary(value) {
    return {
        ok: value.ok,
        transportOk: value.transportOk,
        needsAttention: value.needsAttention,
        cursor: value.cursor,
        warnings: value.warnings,
        lastError: value.lastError,
        lastSyncAt: value.lastSyncAt,
        pending: value.pending,
        pendingTotal: value.pendingTotal,
        pendingProcessed: value.pendingProcessed,
        pulled: value.pulled,
        pushed: value.pushed,
        skipped: value.skipped,
        conflicts: value.conflicts,
        halted: value.halted,
        phase: value.phase,
        assets: normalizeAssetSummary(value.assets),
        assetMode: value.assetMode,
        assetCursor: value.assetCursor,
        assetHeadSeq: value.assetHeadSeq,
    };
}
/** Combine one document pass with the independent asset pass into the single summary the CLI reports. */
function mergeAssetSummary(document, asset) {
    const unsupported = asset.lastError === "asset_unsupported" || asset.assetMode === "unsupported";
    return {
        ...document,
        ok: document.ok && (asset.ok || unsupported),
        needsAttention: document.needsAttention || (!unsupported && asset.needsAttention),
        warnings: [...new Set([...document.warnings, ...asset.warnings])].slice(-50),
        assets: normalizeAssetSummary(asset.assets),
        assetMode: unsupported ? "unsupported" : asset.assetMode,
        assetCursor: asset.assetCursor,
        assetHeadSeq: asset.assetHeadSeq,
    };
}
async function syncDocumentAndAssets(root, clientId, force, documentBudgetMs, budgetMs) {
    const document = asSummary(await new TeamMirror(root, { budgetMs: documentBudgetMs, clientId }).sync(force, undefined, documentBudgetMs));
    let asset;
    try {
        asset = asSummary(await new TeamMirror(root, { budgetMs, clientId }).syncAssets(undefined, budgetMs));
    }
    catch (error) {
        asset = { ...document, ok: false, lastError: errorMessage(error), assets: normalizeAssetSummary(null), assetCursor: 0, assetHeadSeq: 0 };
    }
    return mergeAssetSummary(document, asset);
}
async function mapResult(root, trigger, result) {
    const summary = asSummary(result);
    await writeLastResult(root, trigger, summary);
    return summary;
}
async function retryStateLock(dir, work) {
    let last;
    for (let attempt = 0; attempt < 30; attempt++) {
        try {
            return await withStateLock(dir, work);
        }
        catch (error) {
            last = error;
            if (!(error instanceof Error) || !/sync busy/iu.test(error.message))
                throw error;
            await sleep(100);
        }
    }
    throw last instanceof Error ? last : new Error("sync busy");
}
function conflictSummary(value) {
    return value.map(({ path, kind, createdAt }) => ({ path, kind, createdAt }));
}
async function statusOperation(workspaceRoot) {
    const syncd = await readSyncdState();
    const service = await inspectSyncService();
    const syncdRunning = Boolean(syncd && freshHeartbeat(syncd) && syncdProcessAlive(syncd.pid, syncd.pidStartedAt) &&
        (syncd.managedBy !== "launchd" || service.servicePid === syncd.pid));
    const syncdSummary = syncd
        ? {
            running: syncdRunning,
            pid: syncd.pid,
            uptimeMs: syncdRunning ? Math.max(0, Date.now() - syncd.startedAt) : 0,
            managedBy: syncd.managedBy,
            workspaceCount: Object.keys(syncd.workspaces).length,
            workspaces: syncd.workspaces,
        }
        : { running: false, pid: null, uptimeMs: 0, managedBy: null, workspaceCount: 0, workspaces: {} };
    if (workspaceRoot === undefined || workspaceRoot === null || workspaceRoot === "") {
        const registry = await loadRegistry();
        return {
            bound: Object.keys(registry.workspaces).length > 0,
            registeredWorkspaces: Object.values(registry.workspaces),
            syncd: syncdSummary,
            service,
        };
    }
    const root = await canonicalRoot(workspaceRoot);
    const binding = await loadBinding(root);
    if (!binding) {
        return {
            bound: false,
            root,
            daemon: await readDaemonState(root),
            syncd: syncdSummary,
            service,
        };
    }
    const mirror = new TeamMirror(root);
    let inspected = null;
    let busy = false;
    try {
        inspected = await mirror.inspect();
    }
    catch (error) {
        if (error instanceof Error && /sync busy/iu.test(error.message))
            busy = true;
        else
            throw error;
    }
    const last = await readLastResult(root);
    let conflicts = [];
    try {
        conflicts = conflictSummary(await listConflicts(await boundStateDir(root)));
    }
    catch { /* state is best-effort read-only */ }
    const wsSyncd = syncd?.workspaces[root] ?? null;
    const daemon = await readDaemonState(root);
    return {
        bound: true,
        root,
        workspaceId: binding.workspaceId,
        workspaceType: binding.workspaceType,
        serverUrl: binding.serverUrl,
        busy,
        ...(inspected ?? {}),
        syncMode: wsSyncd?.syncMode ?? daemon?.syncMode ?? "sse",
        assetMode: wsSyncd?.assetMode ?? daemon?.assetMode ?? (inspected?.assetMode ?? "sse"),
        assetCursor: wsSyncd?.assetCursor ?? daemon?.assetCursor ?? inspected?.assetCursor ?? 0,
        assetHeadSeq: wsSyncd?.assetHeadSeq ?? daemon?.assetHeadSeq ?? inspected?.assetHeadSeq ?? 0,
        assets: wsSyncd?.assets ?? daemon?.assets ?? inspected?.assets ?? { pending: 0, pulled: 0, pushed: 0, skipped: 0, conflicts: 0, bytes: 0 },
        sseState: wsSyncd?.sseState ?? daemon?.sseState ?? "idle",
        fallback: wsSyncd?.fallback ?? daemon?.fallback ?? null,
        lastResult: last,
        conflictList: conflicts,
        daemon,
        syncd: syncdSummary,
        service,
    };
}
function assertSecureServerUrl(value) {
    let url;
    try {
        url = new URL(value);
    }
    catch {
        throw new VibeCliError("INVALID_INPUT", "serverUrl is invalid");
    }
    if (!["http:", "https:"].includes(url.protocol))
        throw new VibeCliError("INVALID_INPUT", "serverUrl must use HTTP or HTTPS");
    if (url.protocol === "http:" && !["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname)) {
        throw new VibeCliError("INSECURE_URL", "Public Workbench connections require verified HTTPS");
    }
}
async function connectOperation(input) {
    const root = await canonicalRoot(input.workspaceRoot);
    const existing = await loadBinding(root);
    const serverUrl = typeof input.serverUrl === "string"
        ? input.serverUrl
        : existing?.serverUrl ?? process.env.WORKBENCH_URL;
    const key = typeof input.key === "string" ? input.key : process.env.WORKBENCH_KEY;
    if (!serverUrl)
        throw new VibeCliError("CONNECT_REQUIRES_URL", "A Workbench serverUrl is required for the first connection");
    assertSecureServerUrl(serverUrl);
    if (!key)
        throw new VibeCliError("CONNECT_REQUIRES_KEY", "A Workbench Key is required");
    let result;
    try {
        result = await connectWorkspace(root, { serverUrl, key });
    }
    catch (error) {
        throw mapTeamError(error);
    }
    if (result.status === "bound_to_other")
        return result;
    const clientId = await ensureClientId();
    const budgetMs = operationBudget(input, "connect", DEFAULT_CONNECT_BUDGET_MS);
    const merged = await syncDocumentAndAssets(root, clientId, true, budgetMs, assetBudget(input));
    const sync = await mapResult(root, "connect", merged);
    await clearDisconnect(root);
    const binding = await loadBinding(root);
    if (binding)
        await registerWorkspace(root, binding);
    return { ...result, sync };
}
async function syncOperation(input) {
    const root = await canonicalRoot(input.workspaceRoot);
    const binding = await loadBinding(root);
    if (!binding)
        throw new VibeCliError("NOT_BOUND", "This project is not bound to a Workbench workspace", 3);
    const clientId = await ensureClientId();
    const budgetMs = operationBudget(input, "sync", DEFAULT_SYNC_BUDGET_MS);
    const merged = await syncDocumentAndAssets(root, clientId, true, budgetMs, assetBudget(input));
    // Registering lets the sync service pick the project up; it never starts or replaces the service.
    try {
        await registerWorkspace(root, binding);
    }
    catch { /* manual sync result remains authoritative */ }
    return { root, sync: await mapResult(root, "manual", merged) };
}
async function conflictsOperation(input) {
    const root = await canonicalRoot(input.workspaceRoot);
    if (!await loadBinding(root))
        throw new VibeCliError("NOT_BOUND", "This project is not bound to a Workbench workspace", 3);
    const state = await boundStateDir(root);
    return { root, conflicts: conflictSummary(await listConflicts(state)) };
}
async function resolveOperation(input) {
    const root = await canonicalRoot(input.workspaceRoot);
    if (!await loadBinding(root))
        throw new VibeCliError("NOT_BOUND", "This project is not bound to a Workbench workspace", 3);
    if (typeof input.path !== "string" || !input.path.trim())
        throw new VibeCliError("INVALID_INPUT", "path is required");
    if (!RESOLUTIONS.includes(input.resolution))
        throw new VibeCliError("INVALID_INPUT", `resolution must be one of ${RESOLUTIONS.join(", ")}`);
    if (input.resolution === "merged" && typeof input.content !== "string")
        throw new VibeCliError("INVALID_INPUT", "merged resolution requires content");
    const clientId = await ensureClientId();
    const budgetMs = operationBudget(input, "resolve", DEFAULT_RESOLVE_BUDGET_MS);
    const result = await new TeamMirror(root, { budgetMs, clientId }).resolveConflict(input.path, input.resolution, typeof input.content === "string" ? input.content : undefined, undefined, budgetMs);
    return { root, result };
}
async function resolveBatchOperation(input) {
    const root = await canonicalRoot(input.workspaceRoot);
    if (!await loadBinding(root))
        throw new VibeCliError("NOT_BOUND", "This project is not bound to a Workbench workspace", 3);
    if (!Array.isArray(input.conflicts) || input.conflicts.length < 1 || input.conflicts.length > 500) {
        throw new VibeCliError("INVALID_INPUT", "conflicts must contain 1 to 500 items");
    }
    const items = input.conflicts.map((item, index) => {
        if (!item || typeof item !== "object" || Array.isArray(item))
            throw new VibeCliError("INVALID_INPUT", `conflicts[${index}] must be an object`);
        const value = item;
        if (typeof value.path !== "string" || !value.path.trim())
            throw new VibeCliError("INVALID_INPUT", `conflicts[${index}].path is required`);
        if (!RESOLUTIONS.includes(value.resolution))
            throw new VibeCliError("INVALID_INPUT", `conflicts[${index}].resolution must be one of ${RESOLUTIONS.join(", ")}`);
        if (value.resolution === "merged" && typeof value.content !== "string")
            throw new VibeCliError("INVALID_INPUT", `conflicts[${index}].content is required for merged`);
        return { path: value.path, resolution: value.resolution, ...(typeof value.content === "string" ? { content: value.content } : {}) };
    });
    const clientId = await ensureClientId();
    const budgetMs = operationBudget(input, "resolve", DEFAULT_RESOLVE_BUDGET_MS);
    const result = await new TeamMirror(root, { budgetMs, clientId }).resolveConflicts(items, undefined, budgetMs);
    return { root, result };
}
async function disconnectOperation(input) {
    const root = await canonicalRoot(input.workspaceRoot);
    const dir = stateDir(root);
    // The machine-level sync service keeps running for other projects; this project
    // is unregistered and its credentials are cleared, so nothing syncs it any more.
    const marker = await beginDisconnect(root);
    await unregisterWorkspace(root).catch(() => { });
    await retryStateLock(dir, async () => {
        await migrateLegacyState(dir, await loadDeviceBinding(dir));
        await clearDeviceBinding(dir);
    });
    await endDisconnect(root, marker);
    return { root, bound: false, status: "disconnected" };
}
async function probeJsonEndpoint(url, headers, timeoutMs = 4_000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, { method: "GET", headers: { ...headers, accept: "application/json" }, redirect: "error", signal: controller.signal });
        if (!res.ok) {
            await res.body?.cancel().catch(() => { });
            return { ok: false, status: res.status, body: null };
        }
        const text = await res.text();
        try {
            return { ok: true, status: res.status, body: JSON.parse(text) };
        }
        catch {
            return { ok: true, status: res.status, body: null, error: "invalid_json" };
        }
    }
    catch (error) {
        return { ok: false, status: 0, body: null, error: error instanceof Error ? error.message : String(error) };
    }
    finally {
        clearTimeout(timer);
    }
}
async function probeEndpoint(url, headers, timeoutMs = 4_000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, { method: "GET", headers, redirect: "error", signal: controller.signal });
        // Cancel body immediately so SSE streams don't hang doctor.
        await res.body?.cancel().catch(() => { });
        return { ok: res.ok, status: res.status, headers: res.headers };
    }
    catch (error) {
        return { ok: false, status: 0, headers: new Headers(), error: error instanceof Error ? error.message : String(error) };
    }
    finally {
        clearTimeout(timer);
    }
}
/** Command that (re)installs the sync service; executable from a session where the plugin is loaded. */
export const SERVICE_INSTALL_COMMAND = 'node "${PLUGIN_ROOT}/scripts/vibe.mjs" workbench service-install';
async function doctorOperation(input) {
    const checks = [];
    const hookTrust = await inspectHookTrust();
    checks.push(hookTrust.trusted
        ? { name: "hook_trust", status: "pass", detail: hookTrust.detail }
        : {
            name: "hook_trust",
            status: "warn",
            detail: hookTrust.detail,
            remediation: "Start a Codex session in this project and accept the \"Trust all hooks\" prompt (or run `codex` interactively once); without that, SessionStart never runs and this plugin's context is never injected.",
        });
    const service = await inspectSyncService();
    if (!service.supported) {
        checks.push({ name: "os_service", status: "warn", detail: service.detail });
    }
    else if (service.inspectionFailed) {
        checks.push({ name: "os_service", status: "warn", detail: `Cannot verify launchd ownership or registration of ${service.label}; check launchctl print and plist permissions` });
    }
    else if (!service.installed) {
        checks.push({
            name: "os_service",
            status: "warn",
            detail: `${service.manager} service ${service.label} is not registered; nothing syncs in the background until it is`,
            remediation: `Ask the user, then run \`${SERVICE_INSTALL_COMMAND}\` to register OS auto-start.`,
        });
    }
    else if (!service.matchesCurrentBuild) {
        checks.push({
            name: "os_service",
            status: "warn",
            detail: `${service.label} points to another version (${service.configuredScriptPath ?? "unknown"})`,
            remediation: `Run \`${SERVICE_INSTALL_COMMAND}\` to move the OS service entry to the current version.`,
        });
    }
    else if (!service.loaded) {
        checks.push({
            name: "os_service",
            status: "warn",
            detail: `${service.label} is registered but not loaded`,
            remediation: `Run \`${SERVICE_INSTALL_COMMAND}\` to load and start the service.`,
        });
    }
    else if (service.manager === "launchd" && !service.watchdogLoaded) {
        checks.push({ name: "os_service", status: "warn", detail: `${service.label} watchdog missing or not loaded`,
            remediation: `Run \`${SERVICE_INSTALL_COMMAND}\` to restore the periodic watchdog.` });
    }
    else if (service.platform === "win32" && service.manager === "schtasks" && !service.launcherPath) {
        checks.push({
            name: "os_service",
            status: "warn",
            detail: `${service.label} starts node.exe directly, so a console window opens at logon`,
            remediation: `Run \`${SERVICE_INSTALL_COMMAND}\` to switch the task to the hidden launcher.`,
        });
    }
    else {
        checks.push({ name: "os_service", status: "pass", detail: `${service.manager} service ${service.label} registered and loaded` });
    }
    if (service.configuredNodePath && service.nodePathExists === false) {
        checks.push({
            name: "service_interpreter",
            status: "fail",
            detail: `The interpreter recorded in the service definition no longer exists: ${service.configuredNodePath}`,
            remediation: `Install Node again, then run \`${SERVICE_INSTALL_COMMAND}\` to record the new interpreter path.`,
        });
    }
    const syncd = await readSyncdState();
    const expected = buildIdentity();
    const alive = Boolean(syncd && syncdProcessAlive(syncd.pid, syncd.pidStartedAt));
    if (!alive) {
        checks.push({
            name: "syncd_process",
            status: "fail",
            detail: "vibe-syncd is not running",
            remediation: `Run \`${SERVICE_INSTALL_COMMAND}\` to start vibe-syncd.`,
        });
    }
    else if (!freshHeartbeat(syncd) || (syncd.managedBy === "launchd" && service.servicePid !== syncd.pid)) {
        checks.push({ name: "syncd_process", status: "fail",
            detail: `vibe-syncd (pid ${syncd.pid}) heartbeat is stale or launchd identity is unconfirmed`,
            remediation: `Recheck after wake; if still unhealthy run \`${SERVICE_INSTALL_COMMAND}\`.` });
    }
    else if (syncd.version !== expected.version || (expected.buildHash !== null && syncd.buildHash !== expected.buildHash)) {
        // Any other build, including a rebuild of the same version, needs a service reinstall.
        checks.push({
            name: "syncd_process",
            status: "warn",
            detail: `vibe-syncd (pid ${syncd.pid}) runs version ${syncd.version ?? "unknown"} (build ${syncd.buildHash ?? "unknown"}); this plugin is ${expected.version ?? "unknown"} (build ${expected.buildHash ?? "unknown"})`,
            remediation: `Run \`${SERVICE_INSTALL_COMMAND}\` to restart vibe-syncd on the installed build.`,
        });
    }
    else {
        checks.push({
            name: "syncd_process",
            status: "pass",
            detail: `vibe-syncd running (pid ${syncd.pid}, managedBy=${syncd.managedBy ?? "detached"})`,
        });
    }
    const registry = await loadRegistry();
    let targetRoots = Object.values(registry.workspaces).filter(w => w.enabled).map(w => w.root);
    if (typeof input.workspaceRoot === "string" && input.workspaceRoot.trim()) {
        const root = await canonicalRoot(input.workspaceRoot);
        if (!targetRoots.includes(root))
            targetRoots = [root, ...targetRoots];
    }
    if (targetRoots.length === 0) {
        checks.push({ name: "registry", status: "warn", detail: "No bound workspaces registered in sync-registry.json" });
    }
    else {
        checks.push({ name: "registry", status: "pass", detail: `${targetRoots.length} registered workspace(s)` });
    }
    for (const root of targetRoots) {
        let exists = false;
        try {
            exists = (await stat(root)).isDirectory();
        }
        catch {
            exists = false;
        }
        if (!exists) {
            checks.push({
                name: `workspace:${root}`,
                status: "fail",
                detail: "Workspace directory does not exist on disk",
                remediation: `Disconnect stale entry or restore directory: ${root}`,
            });
            continue;
        }
        const binding = await loadBinding(root);
        if (!binding) {
            checks.push({ name: `workspace:${root}`, status: "warn", detail: "Directory is not bound to Workbench" });
            continue;
        }
        // Check conflicts
        try {
            const conflicts = await listConflicts(await boundStateDir(root));
            if (conflicts.length > 0) {
                checks.push({
                    name: `conflicts:${root}`,
                    status: "warn",
                    detail: `${conflicts.length} unresolved conflict(s): ${conflicts.map(c => c.path).join(", ")}`,
                    remediation: "Run `workbench conflicts` and `workbench resolve` to settle pending conflicts.",
                });
            }
            else {
                checks.push({ name: `conflicts:${root}`, status: "pass", detail: "0 unresolved conflicts" });
            }
        }
        catch { /* ignore */ }
        // Check HTTP healthz, including the schema generation that gates asset support.
        const health = await probeJsonEndpoint(`${binding.serverUrl}/api/healthz`, {});
        if (!health.ok) {
            checks.push({
                name: `http:${binding.serverUrl}`,
                status: "fail",
                detail: `Workbench unreachable (${health.error ?? `http_${health.status}`})`,
                remediation: `Verify ${binding.serverUrl} is running (or ensure your SSH tunnel is active).`,
            });
            continue;
        }
        checks.push({ name: `http:${binding.serverUrl}`, status: "pass", detail: `HTTP reachable (status ${health.status})` });
        const schemaVersion = health.body && typeof health.body === "object" && typeof health.body.schemaVersion === "number"
            ? health.body.schemaVersion
            : null;
        if (schemaVersion !== null && schemaVersion >= 8) {
            checks.push({ name: `schema:${binding.serverUrl}`, status: "pass", detail: `schema v${schemaVersion} supports assets` });
        }
        else {
            checks.push({
                name: `schema:${binding.serverUrl}`,
                status: "warn",
                detail: schemaVersion === null ? "healthz did not report schemaVersion; asset support unknown" : `schema v${schemaVersion} predates asset support (requires v8)`,
                remediation: "Upgrade Workbench server to v8 to sync binary/large .vibe/docs files.",
            });
        }
        // Check SSE endpoint & proxy buffering header
        try {
            const creds = await loadCredentials(root);
            const sseProbe = await probeEndpoint(`${creds.serverUrl}/api/workspaces/${encodeURIComponent(creds.workspaceId)}/events?since=0`, { authorization: `Bearer ${creds.key}`, accept: "text/event-stream" });
            if (sseProbe.status === 404 || sseProbe.status === 405 || sseProbe.status === 501) {
                checks.push({
                    name: `sse:${binding.workspaceId}`,
                    status: "warn",
                    detail: `SSE endpoint unavailable (http_${sseProbe.status}); falling back to 10s polling`,
                    remediation: "Upgrade Workbench server to enable real-time SSE push.",
                });
            }
            else if (!sseProbe.ok) {
                checks.push({
                    name: `sse:${binding.workspaceId}`,
                    status: "fail",
                    detail: `SSE probe failed (${sseProbe.error ?? `http_${sseProbe.status}`})`,
                });
            }
            else {
                const ct = sseProbe.headers.get("content-type") ?? "";
                const buffering = sseProbe.headers.get("x-accel-buffering");
                if (!/text\/event-stream/iu.test(ct)) {
                    checks.push({
                        name: `sse:${binding.workspaceId}`,
                        status: "warn",
                        detail: `Unexpected SSE content-type: ${ct || "none"}`,
                        remediation: "Configure reverse proxy to disable buffering for /api/workspaces/*/events.",
                    });
                }
                else {
                    checks.push({
                        name: `sse:${binding.workspaceId}`,
                        status: "pass",
                        detail: `SSE ready (x-accel-buffering=${buffering ?? "unset"})`,
                    });
                }
            }
        }
        catch (error) {
            checks.push({
                name: `sse:${binding.workspaceId}`,
                status: "fail",
                detail: `Credentials unreadable: ${errorMessage(error)}`,
            });
        }
        // A single missing asset is normal; only the feed route's own status is a capability signal.
        try {
            const creds = await loadCredentials(root);
            const assetProbe = await probeJsonEndpoint(`${creds.serverUrl}/api/workspaces/${encodeURIComponent(creds.workspaceId)}/asset-changes?since=0&limit=1`, { authorization: `Bearer ${creds.key}` });
            if (assetProbe.status === 404 || assetProbe.status === 405 || assetProbe.status === 501) {
                checks.push({
                    name: `assets:${binding.workspaceId}`,
                    status: "warn",
                    detail: `Asset feed unavailable (http_${assetProbe.status}); binary/large files stay local`,
                    remediation: "Upgrade Workbench server and clients to schema v8.",
                });
            }
            else if (!assetProbe.ok) {
                checks.push({ name: `assets:${binding.workspaceId}`, status: "fail", detail: `Asset feed probe failed (${assetProbe.error ?? `http_${assetProbe.status}`})` });
            }
            else {
                checks.push({ name: `assets:${binding.workspaceId}`, status: "pass", detail: "Asset feed reachable" });
            }
        }
        catch (error) {
            checks.push({ name: `assets:${binding.workspaceId}`, status: "fail", detail: `Credentials unreadable: ${errorMessage(error)}` });
        }
    }
    const failCount = checks.filter(c => c.status === "fail").length;
    const warnCount = checks.filter(c => c.status === "warn").length;
    const remediation = [...new Set(checks.map(c => c.remediation).filter((v) => Boolean(v)))];
    return {
        healthy: failCount === 0,
        summary: { pass: checks.length - failCount - warnCount, warn: warnCount, fail: failCount },
        checks,
        remediation,
    };
}
async function serviceInstallOperation() {
    const result = await installSyncService();
    return { service: result };
}
async function serviceUninstallOperation() {
    if (process.platform !== "darwin")
        await stopSyncd().catch(() => { });
    const result = await uninstallSyncService();
    return { service: result };
}
function mapTeamError(error) {
    if (error instanceof VibeCliError)
        return error;
    if (error instanceof TeamError) {
        return new VibeCliError(error.code, error.code, error.status === 401 || error.status === 403 ? 3 : 2);
    }
    return new VibeCliError("WORKBENCH_FAILED", errorMessage(error), 2);
}
export async function workbenchOperation(action, input) {
    try {
        switch (action) {
            case "connect": return await connectOperation(input);
            case "status": return await statusOperation(input.workspaceRoot);
            case "sync": return await syncOperation(input);
            case "conflicts": return await conflictsOperation(input);
            case "resolve": return await resolveOperation(input);
            case "resolve-batch": return await resolveBatchOperation(input);
            case "disconnect": return await disconnectOperation(input);
            case "doctor": return await doctorOperation(input);
            case "service-install": return await serviceInstallOperation();
            case "service-uninstall": return await serviceUninstallOperation();
            default: throw new VibeCliError("INVALID_INPUT", `Unsupported Workbench operation: ${action}`);
        }
    }
    catch (error) {
        throw mapTeamError(error);
    }
}
