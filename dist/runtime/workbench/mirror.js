import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { parseManifest, serializeManifest, hashContent } from "../../shared/team-contracts/manifest.js";
import { validateChanges } from "../../shared/team-contracts/change-feed.js";
import { validateSyncPath } from "../../shared/team-contracts/layout.js";
import { loadCredentials } from "./binding.js";
import { stateDir, workspaceStateDir, migrateLegacyState, withStateLock, withAssetStateLock } from "./device-state.js";
import { SafeFiles } from "./files.js";
import { TeamClient, TeamError, object } from "./client.js";
import { AssetClient } from "./asset-client.js";
import { decodeText, validText } from "../../shared/team-contracts/limits.js";
import { scanSyncFiles, MAX_SYNC_BYTES } from "./scan.js";
import { planPull, planPush } from "./sync-plan.js";
import { clearConflict, getConflict, listConflicts, recordConflict, preserveRecovery, recordAssetConflict, resolveAssetConflict, assetRecoveryFile } from "./conflicts.js";
import { emptyAssetManifest, loadAssetManifest, saveAssetManifest, assetEntry, setAssetEntry, removeAssetEntry } from "./asset-manifest.js";
const hash = (b) => (b === null ? null : hashContent(b));
// Keep each page small enough to return and checkpoint within the daemon budget.
// Workbench includes document bytes in change-feed pages; 200 records can exceed
// both the client response cap and a short sync budget on a remote tunnel.
const PULL_BATCH_LIMIT = 25;
const ASSET_PAGE_LIMIT = 500;
function mediaTypeForPath(path) {
    const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
    if (extension === 'pdf')
        return 'application/pdf';
    if (extension === 'png')
        return 'image/png';
    if (extension === 'jpg' || extension === 'jpeg')
        return 'image/jpeg';
    if (extension === 'gif')
        return 'image/gif';
    if (extension === 'webp')
        return 'image/webp';
    if (extension === 'txt')
        return 'text/plain';
    return 'application/octet-stream';
}
/** Two-way sync of AGENTS.md and .vibe/ against one workspace. Device state (manifest, conflicts, Key) lives outside the project. */
export class TeamMirror {
    root;
    files;
    options;
    workspace = null;
    manifest = { schemaVersion: 1, cursor: 0, entries: {} };
    assetManifest = emptyAssetManifest();
    creds = null;
    client = null;
    assetClient = null;
    dir = '';
    deadline = 0;
    signal;
    warnings = new Set();
    lastSyncAt = null;
    lastError = null;
    halted = null;
    pending = 0;
    pendingTotal = 0;
    pendingProcessed = 0;
    pulled = 0;
    pushed = 0;
    skipped = 0;
    phase = 'idle';
    transportOk = true;
    conflictCount = 0;
    assetMode = 'sse';
    assetHeadSeq = 0;
    assetBytes = 0;
    assetSchemaUnsupported = false;
    failures = 0;
    nextAttempt = 0;
    constructor(root, options = {}) { this.root = root; this.options = options; this.files = new SafeFiles(root); }
    status() {
        const needsAttention = this.lastError !== null || this.halted !== null || this.conflictCount > 0;
        return {
            ok: this.transportOk && !needsAttention,
            transportOk: this.transportOk,
            needsAttention,
            cursor: this.manifest.cursor,
            warnings: [...this.warnings].slice(-50),
            lastError: this.lastError,
            lastSyncAt: this.lastSyncAt,
            pending: this.pending,
            pendingTotal: this.pendingTotal,
            pendingProcessed: this.pendingProcessed,
            pulled: this.pulled,
            pushed: this.pushed,
            skipped: this.skipped,
            conflicts: this.conflictCount,
            halted: this.halted,
            phase: this.phase,
            assets: {
                pending: this.pending, pulled: this.pulled, pushed: this.pushed, skipped: this.skipped,
                conflicts: this.conflictCount, bytes: this.assetBytes,
            },
            assetMode: this.assetMode,
            assetCursor: this.assetManifest.cursor,
            assetHeadSeq: this.assetHeadSeq,
        };
    }
    warn(m) { this.warnings.add(m); if (this.warnings.size > 100)
        this.warnings.delete(this.warnings.values().next().value); }
    check() { if (this.signal?.aborted || Date.now() >= this.deadline)
        throw new TeamError('budget_exhausted'); }
    entry(path) { return Object.hasOwn(this.manifest.entries, path) ? this.manifest.entries[path] : undefined; }
    asset(path) { return path.startsWith('.vibe/docs/') ? assetEntry(this.assetManifest, path) : undefined; }
    setEntry(path, version, h) {
        if (h === null)
            delete this.manifest.entries[path];
        else
            Object.defineProperty(this.manifest.entries, path, { value: { version, hash: h }, enumerable: true, configurable: true, writable: true });
    }
    setAsset(path, version, h, size, mtimeMs) {
        this.assetManifest = setAssetEntry(this.assetManifest, path, { version, hash: h, size, mtimeMs });
    }
    removeAsset(path) {
        this.assetManifest = removeAssetEntry(this.assetManifest, path);
    }
    setAssetCursor(seq) {
        this.assetManifest = { ...this.assetManifest, cursor: seq };
    }
    async saveAssets() {
        await saveAssetManifest(this.dir, this.assetManifest);
    }
    async loadAssets() {
        const loaded = await loadAssetManifest(this.dir);
        this.assetManifest = loaded.manifest;
        if (loaded.warning)
            this.warn(loaded.warning);
    }
    selectState(dir) {
        if (this.dir !== dir) {
            this.dir = dir;
            this.halted = null;
            this.nextAttempt = 0;
            this.failures = 0;
            this.lastError = null;
            this.lastSyncAt = null;
            this.conflictCount = 0;
            this.warnings.clear();
            this.pending = 0;
            this.pendingTotal = 0;
            this.pendingProcessed = 0;
            this.pulled = 0;
            this.pushed = 0;
            this.skipped = 0;
            this.phase = 'idle';
            this.transportOk = true;
            this.manifest = { schemaVersion: 1, cursor: 0, entries: {} };
            this.assetManifest = emptyAssetManifest();
            this.assetClient = null;
            this.assetMode = 'sse';
            this.assetHeadSeq = 0;
            this.assetBytes = 0;
            this.assetSchemaUnsupported = false;
        }
    }
    async loadManifest() {
        try {
            return parseManifest(await readFile(join(this.dir, 'manifest.json'), 'utf8'));
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return { schemaVersion: 1, cursor: 0, entries: {} };
            throw new TeamError('manifest_corrupt');
        }
    }
    async save() {
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        const tmp = join(this.dir, '.tmp-' + randomUUID());
        try {
            await writeFile(tmp, serializeManifest(this.manifest), { flag: 'wx', mode: 0o600, flush: true });
            await rename(tmp, join(this.dir, 'manifest.json'));
        }
        finally {
            await rm(tmp, { force: true });
        }
    }
    prefix() { return `/workspaces/${this.creds.workspaceId}`; }
    request(path, method = 'GET', body, headers = {}) {
        this.check();
        const requestHeaders = { ...headers };
        if (this.options.clientId && (method === 'PUT' || method === 'DELETE')) {
            requestHeaders['x-vibe-client-id'] = this.options.clientId;
        }
        return this.client.request(path, method, body, requestHeaders, this.deadline, this.signal);
    }
    docUrl(path) { return `${this.prefix()}/documents/${encodeURIComponent(path)}`; }
    async current(path) {
        try {
            const d = object(await this.request(this.docUrl(path)));
            if (d.path !== path || !Number.isSafeInteger(d.version) || d.version < 1)
                throw new TeamError('invalid_response');
            if (d.content === null)
                return { version: d.version, hash: null, content: null };
            if (typeof d.content !== 'string' || !validText(d.content) || Buffer.byteLength(d.content) > MAX_SYNC_BYTES || hashContent(d.content) !== d.hash)
                throw new TeamError('invalid_content_hash');
            return { version: d.version, hash: d.hash, content: d.content };
        }
        catch (error) {
            if (error instanceof TeamError && error.status === 404)
                return null;
            throw error;
        }
    }
    /** Cloud state for one path arrives (content null = deleted). Local unsynced work is never overwritten; it goes to the conflict store. */
    async applyRemote(path, content, version, h) {
        this.check();
        const other = this.asset(path);
        if (other && content === null) {
            // The other kind still owns the local file; its pass reconciles the path.
            this.setEntry(path, version, null);
            await this.save();
            return;
        }
        if (other && content !== null) {
            if (!validText(content) || Buffer.byteLength(content) > MAX_SYNC_BYTES)
                throw new TeamError('invalid_content');
            let liveAsset = false;
            try {
                const current = await this.currentAsset(path);
                liveAsset = current !== null && !current.deleted;
            }
            catch (error) {
                if (!(error instanceof TeamError) || (error.status !== 405 && error.status !== 501))
                    throw error;
            }
            if (liveAsset) {
                // The server still has this path as an asset; the document change is stale.
                this.setEntry(path, version, h);
                await this.save();
                return;
            }
            const info = await this.files.stat(path);
            const local = info === null ? null : await this.files.hash(path);
            const localHash = local?.hash ?? null;
            if (info !== null && localHash !== other.hash) {
                await recordAssetConflict(this.dir, {
                    path, kind: 'both_modified', localFile: await this.files.path(path), localHash, localSize: info.size,
                    remoteHash: h, remoteSize: Buffer.byteLength(content), baseVersion: other.version, remoteVersion: version,
                });
                this.warn(`conflict: ${path}`);
                this.conflictCount = (await listConflicts(this.dir)).length;
            }
            this.removeAsset(path);
            await this.saveAssets();
            await this.files.remove(path, localHash ?? undefined);
            await this.files.write(path, content, null);
            this.setEntry(path, version, h);
            await this.save();
            return;
        }
        const snap = await this.files.read(path), e = this.entry(path), plan = planPull(e, hash(snap), h);
        if (snap !== null) {
            if (snap.length > MAX_SYNC_BYTES) {
                this.warn(`blocked (over 1 MiB): ${path}`);
                throw new TeamError('local_file_too_large');
            }
            try {
                decodeText(snap);
            }
            catch {
                this.warn(`blocked (not UTF-8): ${path}`);
                throw new TeamError('local_invalid_utf8');
            }
        }
        if (content !== null && (!validText(content) || Buffer.byteLength(content) > MAX_SYNC_BYTES))
            throw new TeamError('invalid_content');
        if (plan.action === 'conflict') {
            const local = snap === null ? null : decodeText(snap), previous = await getConflict(this.dir, path);
            await recordConflict(this.dir, { path, kind: plan.kind, local, remote: content, baseVersion: e?.version ?? 0, remoteVersion: version });
            if (previous && previous.local !== local)
                this.warn(`additional recovery saved in device-private recoveries: ${path}`);
            this.warn(`conflict: ${path}`);
            this.conflictCount = (await listConflicts(this.dir)).length;
        }
        if (plan.action !== 'adopt') {
            if (content === null) {
                if (snap !== null)
                    await this.files.remove(path, hash(snap));
            }
            else
                await this.files.write(path, content, hash(snap));
        }
        this.setEntry(path, version, h);
    }
    async pull() {
        let limit = PULL_BATCH_LIMIT;
        for (;;) {
            this.check();
            let v;
            try {
                v = await this.request(`${this.prefix()}/changes?since=${this.manifest.cursor}&limit=${limit}`);
            }
            catch (error) {
                if (error instanceof TeamError && error.code === 'response_too_large' && limit > 1) {
                    limit = Math.max(1, Math.floor(limit / 2));
                    this.warn(`change page exceeded response cap; retrying at ${limit} records`);
                    continue;
                }
                throw error;
            }
            validateChanges(this.manifest.cursor, v.changes);
            if (v.nextSeq !== (v.changes.at(-1)?.seq ?? this.manifest.cursor) || typeof v.hasMore !== 'boolean' || (v.hasMore && v.changes.length === 0))
                throw new TeamError('invalid_batch');
            for (const c of v.changes) {
                const known = this.entry(c.path);
                if (!validateSyncPath(c.path).ok)
                    throw new TeamError('unsafe_remote_path');
                else if (!known || known.version < c.version) {
                    if (c.op === 'delete')
                        await this.applyRemote(c.path, null, c.version, null);
                    else {
                        if (typeof c.content !== 'string' || hashContent(c.content) !== c.hash)
                            throw new TeamError('invalid_content_hash');
                        await this.applyRemote(c.path, c.content, c.version, c.hash);
                    }
                }
                this.manifest.cursor = c.seq;
                this.pulled++;
                await this.save();
            }
            if (!v.hasMore)
                return;
        }
    }
    async push() {
        const scan = await scanSyncFiles(this.root, () => this.check());
        scan.warnings.forEach((w) => this.warn(w));
        const assetPaths = new Set(scan.assets.map((asset) => asset.path));
        const candidates = [...new Set([...scan.files, ...Object.keys(this.manifest.entries)])].sort();
        const jobs = [];
        for (const path of candidates) {
            this.check();
            if (assetPaths.has(path) || this.asset(path))
                continue;
            if (!validateSyncPath(path).ok)
                throw new TeamError('unsafe_manifest_path');
            const snap = await this.files.read(path), plan = planPush(this.entry(path), hash(snap));
            if (plan.action === 'noop')
                continue;
            if (snap !== null) {
                if (snap.byteLength > MAX_SYNC_BYTES) {
                    this.warn(`blocked (over 1 MiB): ${path}`);
                    this.skipped++;
                    continue;
                }
                try {
                    decodeText(snap);
                }
                catch {
                    this.warn(`blocked (not UTF-8): ${path}`);
                    this.skipped++;
                    continue;
                }
            }
            jobs.push(path);
        }
        this.pendingTotal = jobs.length;
        this.pendingProcessed = 0;
        this.pending = jobs.length;
        for (const path of jobs) {
            this.check();
            const snap = await this.files.read(path), plan = planPush(this.entry(path), hash(snap));
            let uploaded = false;
            if (plan.action !== 'noop') {
                let content = null;
                if (snap !== null) {
                    if (snap.byteLength > MAX_SYNC_BYTES)
                        this.skipped++;
                    else {
                        try {
                            content = decodeText(snap);
                        }
                        catch {
                            this.skipped++;
                        }
                    }
                }
                if (snap === null || content !== null) {
                    try {
                        const r = await this.request(this.docUrl(path), plan.action === 'pushDelete' ? 'DELETE' : 'PUT', plan.action === 'pushDelete' ? undefined : { content }, { 'if-match': String(plan.baseVersion) });
                        if (!Number.isSafeInteger(r.version) || r.version < 1 || r.hash !== hash(snap))
                            throw new TeamError('invalid_response');
                        this.setEntry(path, r.version, hash(snap));
                        uploaded = true;
                    }
                    catch (error) {
                        if (!(error instanceof TeamError) || error.status !== 409)
                            throw error;
                        const doc = await this.current(path);
                        if (doc)
                            await this.applyRemote(path, doc.content, doc.version, doc.hash);
                        else
                            this.warn(`untracked after conflict: ${path}`);
                    }
                }
            }
            await this.save();
            if (uploaded)
                this.pushed++;
            this.pendingProcessed++;
            this.pending = Math.max(0, this.pendingTotal - this.pendingProcessed);
        }
    }
    /**
     * Close conflicts whose two current sides have converged. A newly observed
     * conflict is deliberately excluded, and any older saved local snapshot is
     * preserved before its record is removed.
     */
    async reconcileConvergedConflicts(preexisting) {
        let reconciled = 0;
        for (const conflict of await listConflicts(this.dir)) {
            if (!preexisting.has(conflict.path))
                continue;
            if (conflict.fileKind === 'asset')
                continue;
            const entry = this.entry(conflict.path);
            if (!entry)
                continue;
            const snap = await this.files.read(conflict.path);
            if (snap === null || entry.hash !== hash(snap))
                continue;
            const local = decodeText(snap);
            const matchesSavedLocal = local === conflict.local;
            const cloudAdvanced = entry.version > conflict.remoteVersion;
            if (!matchesSavedLocal && !cloudAdvanced)
                continue;
            if (!matchesSavedLocal) {
                await preserveRecovery(this.dir, conflict.path, conflict.local, {
                    baseVersion: conflict.baseVersion,
                    remoteVersion: conflict.remoteVersion,
                });
            }
            await clearConflict(this.dir, conflict.path);
            reconciled++;
        }
        this.conflictCount = (await listConflicts(this.dir)).length;
        if (reconciled > 0)
            this.warn(`auto-reconciled ${reconciled} converged conflict(s)`);
    }
    async prepareMutation(real, signal, budgetMs, phase) {
        this.creds = await loadCredentials(this.root);
        await migrateLegacyState(stateDir(real), this.creds);
        this.selectState(workspaceStateDir(stateDir(real), this.creds));
        this.manifest = await this.loadManifest();
        await this.loadAssets();
        this.signal = signal;
        this.deadline = Date.now() + (budgetMs ?? this.options.budgetMs ?? 60000);
        this.client = new TeamClient(this.creds.serverUrl, this.creds.key);
        this.assetClient = new AssetClient(this.creds.serverUrl, this.creds.key, this.creds.workspaceId);
        this.lastError = null;
        this.transportOk = true;
        this.pending = 0;
        this.pendingTotal = 0;
        this.pendingProcessed = 0;
        this.pulled = 0;
        this.pushed = 0;
        this.skipped = 0;
        this.phase = phase;
        this.conflictCount = (await listConflicts(this.dir)).length;
    }
    /** Caller must hold the project state lock. */
    async resolveConflictLocked(path, resolution, content) {
        this.check();
        const conflict = await getConflict(this.dir, path);
        if (!conflict)
            throw new TeamError('no_such_conflict');
        if (conflict.fileKind === 'asset')
            return this.resolveAssetConflictLocked(conflict, resolution);
        const doc = await this.current(path);
        const cloudVersion = doc?.version ?? 0;
        if (cloudVersion !== conflict.remoteVersion) {
            const updated = await recordConflict(this.dir, { path, kind: conflict.kind, local: conflict.local, remote: doc?.content ?? null, baseVersion: conflict.baseVersion, remoteVersion: cloudVersion });
            return { status: 'cloud_changed', path, kind: updated.kind, remote: updated.remote, remoteVersion: cloudVersion };
        }
        if (!['keep_remote', 'accept_delete', 'keep_local', 'keep_modified', 'merged'].includes(resolution))
            throw new TeamError('invalid_resolution');
        const localBefore = await this.files.read(path);
        if (localBefore !== null && localBefore.length > MAX_SYNC_BYTES)
            throw new TeamError('local_file_too_large');
        const localText = localBefore === null ? null : decodeText(localBefore);
        if (localText !== conflict.remote && localText !== conflict.local && hash(localBefore) !== (this.entry(path)?.hash ?? null)) {
            await preserveRecovery(this.dir, path, localText, { baseVersion: conflict.baseVersion, remoteVersion: conflict.remoteVersion });
            this.warn(`additional recovery saved in device-private recoveries: ${path}`);
        }
        if (resolution === 'keep_remote' || resolution === 'accept_delete') {
            if (!doc)
                throw new TeamError('cloud_document_missing');
            if (resolution === 'accept_delete' && doc.content !== null)
                throw new TeamError('cloud_not_deleted');
            const snap = localBefore;
            if (doc.content === null) {
                if (snap !== null)
                    await this.files.remove(path, hash(snap));
            }
            else if (hash(snap) !== doc.hash)
                await this.files.write(path, doc.content, hash(snap));
            this.setEntry(path, doc.version, doc.hash);
        }
        else {
            const next = resolution === 'merged' ? content : conflict.local;
            if (resolution === 'merged' && typeof next !== 'string')
                throw new TeamError('content_required');
            const snap = localBefore;
            if (next === null || next === undefined) {
                const r = await this.request(this.docUrl(path), 'DELETE', undefined, { 'if-match': String(cloudVersion) });
                if (!Number.isSafeInteger(r.version) || r.version < 1 || r.hash !== null)
                    throw new TeamError('invalid_response');
                if (snap !== null)
                    await this.files.remove(path, hash(snap));
                this.setEntry(path, r.version, null);
            }
            else {
                if (!validText(next))
                    throw new TeamError('invalid_content');
                if (Buffer.byteLength(next) > MAX_SYNC_BYTES)
                    throw new TeamError('document_too_large');
                const r = await this.request(this.docUrl(path), 'PUT', { content: next }, { 'if-match': String(cloudVersion) });
                if (!Number.isSafeInteger(r.version) || r.version < 1 || r.hash !== hashContent(next))
                    throw new TeamError('invalid_response');
                if (hash(snap) !== hashContent(next))
                    await this.files.write(path, next, hash(snap));
                this.setEntry(path, r.version, hashContent(next));
            }
        }
        await this.save();
        await clearConflict(this.dir, path);
        this.conflictCount = (await listConflicts(this.dir)).length;
        return { status: 'resolved', path, resolution, remainingConflicts: this.conflictCount };
    }
    /** Apply the user's decision for one conflict. If the cloud moved on since the conflict was recorded, only the record is refreshed and nothing is overwritten. */
    async resolveConflict(path, resolution, content, signal, budgetMs) {
        const real = await realpath(this.root);
        return withStateLock(stateDir(real), async () => {
            await this.prepareMutation(real, signal, budgetMs, 'resolve');
            const result = await this.resolveConflictLocked(path, resolution, content);
            this.phase = 'complete';
            return result;
        });
    }
    /** Resolve several conflicts under one lock so the sync daemon cannot interleave between decisions. */
    async resolveConflicts(items, signal, budgetMs) {
        const real = await realpath(this.root);
        return withStateLock(stateDir(real), async () => {
            await this.prepareMutation(real, signal, budgetMs, 'resolve');
            const results = [];
            let currentPath = null;
            try {
                for (const item of items) {
                    currentPath = item.path;
                    results.push(await this.resolveConflictLocked(item.path, item.resolution, item.content));
                }
                this.phase = 'complete';
                return { complete: true, lastError: null, results, remainingConflicts: this.conflictCount };
            }
            catch (error) {
                this.lastError = error instanceof TeamError ? error.code : 'local_sync_failed';
                this.transportOk = this.lastError === 'budget_exhausted';
                this.conflictCount = (await listConflicts(this.dir)).length;
                results.push({ status: 'error', path: currentPath, error: this.lastError });
                return { complete: false, lastError: this.lastError, transportOk: this.transportOk, results, remainingConflicts: this.conflictCount };
            }
        });
    }
    async currentAsset(path) {
        try {
            const versions = await this.assetClient.assetHistory(path, { deadline: this.deadline, signal: this.signal });
            const current = versions.at(-1);
            if (!current)
                return null;
            return { version: current.version, deleted: current.op === 'delete', hash: current.hash, size: current.size, mediaType: current.mediaType };
        }
        catch (error) {
            if (error instanceof TeamError && error.status === 404)
                return null;
            throw error;
        }
    }
    async localAsset(path) {
        const info = await this.files.stat(path);
        if (info === null)
            return { hash: null, size: null, mtimeMs: null };
        const baseline = this.asset(path);
        if (baseline && baseline.size === info.size && baseline.mtimeMs === info.mtimeMs) {
            return { hash: baseline.hash, size: info.size, mtimeMs: info.mtimeMs };
        }
        const current = await this.files.hash(path);
        if (current === null)
            return { hash: null, size: null, mtimeMs: null };
        return { hash: current.hash, size: current.size, mtimeMs: current.mtimeMs };
    }
    async downloadAssetVersion(path, version, expectedHash, expectedSize) {
        const got = await this.assetClient.getAsset(path, { version, deadline: this.deadline, signal: this.signal });
        try {
            const written = await this.files.writeStream(path, got.body, { expectedHash, expectedSize, signal: this.signal });
            this.setAsset(path, got.version, written.hash, written.size, written.mtimeMs);
            this.assetBytes += written.size;
        }
        catch (error) {
            got.body.destroy();
            throw error;
        }
    }
    async recordAssetConflictState(path, kind, localHash, remoteHash, remoteSize, baseVersion, remoteVersion) {
        const info = localHash === null ? null : await this.files.stat(path);
        await recordAssetConflict(this.dir, {
            path, kind, localFile: info === null ? null : await this.files.path(path), localHash, localSize: info?.size ?? null,
            remoteHash, remoteSize, baseVersion, remoteVersion,
        });
        this.warn(`conflict: ${path}`);
        this.conflictCount = (await listConflicts(this.dir)).length;
    }
    async localDocument(path) {
        const info = await this.files.stat(path);
        if (info === null || info.size > MAX_SYNC_BYTES)
            return false;
        const bytes = await this.files.read(path);
        if (bytes === null)
            return false;
        try {
            decodeText(bytes);
            return true;
        }
        catch {
            return false;
        }
    }
    async applyAssetChange(change) {
        const path = change.path;
        if (await this.localDocument(path)) {
            // The path is locally a document; its pass owns the kind switch.
            if (change.op === 'upsert')
                this.setAsset(path, change.version, change.hash, change.size, 0);
            return;
        }
        const baseline = this.asset(path), doc = this.entry(path), local = await this.localAsset(path);
        // The feed includes our own writes; a version we already hold cannot override newer local work.
        if (baseline && change.version <= baseline.version)
            return;
        const remoteHash = change.op === 'upsert' ? change.hash : null;
        if (change.op === 'delete' && doc) {
            this.removeAsset(path);
            await this.saveAssets();
            return;
        }
        if (change.op === 'upsert' && doc) {
            if (local.hash !== null && local.hash !== doc.hash) {
                await this.recordAssetConflictState(path, 'both_modified', local.hash, remoteHash, change.size ?? null, doc.version, change.version);
            }
            this.setEntry(path, 0, null);
            await this.save();
            await this.downloadAssetVersion(path, change.version, remoteHash, change.size);
            return;
        }
        const plan = planPull(baseline, local.hash, remoteHash);
        if (plan.action === 'conflict') {
            await this.recordAssetConflictState(path, plan.kind, local.hash, remoteHash, change.size ?? null, baseline?.version ?? 0, change.version);
        }
        if (plan.action === 'adopt') {
            if (change.op === 'delete')
                this.removeAsset(path);
            else
                this.setAsset(path, change.version, remoteHash, change.size, local.mtimeMs ?? 0);
            return;
        }
        if (change.op === 'delete') {
            await this.files.remove(path, local.hash ?? undefined);
            this.removeAsset(path);
        }
        else {
            await this.downloadAssetVersion(path, change.version, remoteHash, change.size);
        }
    }
    /** The server's schema is the capability gate; a single asset 404 never is. */
    async schemaSupportsAssets() {
        try {
            const response = await fetch(`${this.creds.serverUrl}/api/healthz`, {
                headers: { accept: 'application/json' },
                redirect: 'error',
                signal: this.signal ? AbortSignal.any([this.signal, AbortSignal.timeout(4000)]) : AbortSignal.timeout(4000),
            });
            if (!response.ok)
                return null;
            const body = await response.json();
            if (!body || typeof body !== 'object' || typeof body.schemaVersion !== 'number')
                return null;
            return body.schemaVersion >= 8;
        }
        catch {
            return null;
        }
    }
    async pullAssetFeed() {
        let since = this.assetManifest.cursor, head = since;
        const merged = new Map();
        for (;;) {
            this.check();
            const batch = await this.assetClient.assetChanges(since, ASSET_PAGE_LIMIT, { deadline: this.deadline, signal: this.signal })
                .catch((error) => {
                // The feed route itself is the capability gate; a single missing asset is not.
                if (error instanceof TeamError && error.status === 404)
                    throw new TeamError('asset_unsupported', 404);
                throw error;
            });
            head = batch.headSeq;
            this.assetHeadSeq = head;
            const changes = batch.changes;
            if (changes.length === 0) {
                if (since !== head)
                    throw new TeamError('invalid_batch');
                break;
            }
            for (const change of changes) {
                merged.set(change.path, change);
                since = change.seq;
            }
            if (since >= head)
                break;
        }
        for (const change of [...merged.values()].sort((a, b) => a.seq - b.seq)) {
            this.check();
            await this.applyAssetChange(change);
            this.setAssetCursor(change.seq);
            await this.saveAssets();
            this.pulled++;
        }
    }
    async switchDocumentToAsset(path, baseline) {
        try {
            await this.request(this.docUrl(path), 'DELETE', undefined, { 'if-match': String(baseline.version) });
        }
        catch (error) {
            if (!(error instanceof TeamError) || (error.status !== 404 && error.status !== 409))
                throw error;
            if (error.status === 409) {
                const doc = await this.current(path);
                if (doc && doc.content !== null) {
                    this.warn(`kind switch blocked by changed document: ${path}`);
                    return false;
                }
            }
        }
        this.setEntry(path, 0, null);
        await this.save();
        return true;
    }
    async switchAssetToDocument(path) {
        const baseline = this.asset(path);
        if (!baseline)
            return;
        try {
            await this.assetClient.deleteAsset(path, { expectedVersion: baseline.version, clientId: this.options.clientId, deadline: this.deadline, signal: this.signal });
        }
        catch (error) {
            if (!(error instanceof TeamError) || (error.status !== 404 && error.status !== 409))
                throw error;
            if (error.status === 409) {
                const current = await this.currentAsset(path);
                if (!current || !current.deleted) {
                    this.warn(`kind switch blocked by changed asset: ${path}`);
                    return;
                }
            }
        }
        this.removeAsset(path);
        await this.saveAssets();
        const bytes = await this.files.read(path);
        if (bytes === null)
            return;
        const content = decodeText(bytes);
        const doc = await this.current(path);
        try {
            const result = await this.request(this.docUrl(path), 'PUT', { content }, { 'if-match': String(doc?.version ?? 0) });
            if (!Number.isSafeInteger(result.version) || result.version < 1 || result.hash !== hashContent(content))
                throw new TeamError('invalid_response');
            this.setEntry(path, result.version, hashContent(content));
            await this.save();
            this.pushed++;
        }
        catch (error) {
            if (error instanceof TeamError && error.status === 409)
                this.warn(`document changed after asset switch: ${path}`);
            else
                throw error;
        }
    }
    async reconcileAssetConflict(path, current) {
        await this.applyAssetChange({
            seq: this.assetManifest.cursor, path, op: current.deleted ? 'delete' : 'upsert', version: current.version,
            ...(current.deleted ? {} : { hash: current.hash, size: current.size, mediaType: current.mediaType }),
        });
        await this.saveAssets();
    }
    async pushAsset(path, size) {
        const local = await this.localAsset(path), baseline = this.asset(path), plan = planPush(baseline, local.hash);
        if (plan.action === 'noop') {
            if (baseline && local.mtimeMs !== null && baseline.mtimeMs !== local.mtimeMs) {
                this.setAsset(path, baseline.version, baseline.hash, baseline.size, local.mtimeMs);
                await this.saveAssets();
            }
            return;
        }
        if (local.hash === null || local.size === null || local.size !== size)
            return;
        const file = await this.files.path(path);
        try {
            const result = await this.assetClient.putAsset(path, file, {
                hash: local.hash, size: local.size, mediaType: mediaTypeForPath(path),
                expectedVersion: plan.baseVersion, clientId: this.options.clientId, deadline: this.deadline, signal: this.signal,
            });
            this.setAsset(path, result.version, result.hash, result.size, local.mtimeMs ?? 0);
            await this.saveAssets();
            this.assetBytes += local.size;
            this.pushed++;
        }
        catch (error) {
            if (!(error instanceof TeamError))
                throw error;
            if (error.status === 405 || error.status === 501)
                throw new TeamError('asset_unsupported', error.status);
            if (error.status === 410)
                throw error;
            if (error.status === 413) {
                this.warn(`${error.code}: ${path}`);
                this.lastError = error.code;
                this.skipped++;
                return;
            }
            if (error.status === 409) {
                if (error.code === 'path_kind_conflict' || error.code === 'source_path_conflict') {
                    this.warn(`${error.code}: ${path}`);
                    return;
                }
                const current = await this.currentAsset(path);
                if (!current) {
                    this.warn(`asset conflict without current metadata: ${path}`);
                    return;
                }
                if (current.deleted) {
                    // A tombstone still owns the version; reviving must advance it, not start over.
                    try {
                        const revived = await this.assetClient.putAsset(path, file, {
                            hash: local.hash, size: local.size, mediaType: mediaTypeForPath(path),
                            expectedVersion: current.version, clientId: this.options.clientId, deadline: this.deadline, signal: this.signal,
                        });
                        this.setAsset(path, revived.version, revived.hash, revived.size, local.mtimeMs ?? 0);
                        await this.saveAssets();
                        this.assetBytes += local.size;
                        this.pushed++;
                    }
                    catch (retry) {
                        if (!(retry instanceof TeamError) || retry.status !== 409)
                            throw retry;
                        const latest = await this.currentAsset(path);
                        if (!latest) {
                            this.warn(`asset conflict without current metadata: ${path}`);
                            return;
                        }
                        await this.reconcileAssetConflict(path, latest);
                    }
                    return;
                }
                await this.reconcileAssetConflict(path, current);
                return;
            }
            if (error.status === 404) {
                this.warn(`asset missing after upload attempt: ${path}`);
                return;
            }
            throw error;
        }
    }
    async deleteAssetRemote(path) {
        const baseline = this.asset(path);
        if (!baseline)
            return;
        let info;
        try {
            info = await this.files.stat(path);
        }
        catch {
            this.warn(`blocked (unsafe filesystem path): ${path}`);
            this.skipped++;
            return;
        }
        if (info !== null) {
            this.warn(`blocked (over 50 MB or unreadable): ${path}`);
            this.skipped++;
            return;
        }
        try {
            const result = await this.assetClient.deleteAsset(path, { expectedVersion: baseline.version, clientId: this.options.clientId, deadline: this.deadline, signal: this.signal });
            // Keep the tombstone version so a local re-create and our own feed echo both advance from it.
            this.setAsset(path, result.version, baseline.hash, baseline.size, baseline.mtimeMs);
            await this.saveAssets();
            this.pushed++;
        }
        catch (error) {
            if (!(error instanceof TeamError))
                throw error;
            if (error.status === 405 || error.status === 501)
                throw new TeamError('asset_unsupported', error.status);
            if (error.status === 404) {
                this.removeAsset(path);
                await this.saveAssets();
                return;
            }
            if (error.status === 409) {
                const current = await this.currentAsset(path);
                if (!current) {
                    this.removeAsset(path);
                    await this.saveAssets();
                    return;
                }
                await this.reconcileAssetConflict(path, current);
                return;
            }
            throw error;
        }
    }
    async pushAssets() {
        const scan = await scanSyncFiles(this.root, () => this.check());
        scan.warnings.forEach((warning) => this.warn(warning));
        const documents = new Set(scan.documents), assets = new Map(scan.assets.map((asset) => [asset.path, asset.size]));
        const handled = new Set();
        this.pendingTotal = documents.size + assets.size + Object.keys(this.assetManifest.entries).length;
        this.pendingProcessed = 0;
        for (const path of documents) {
            this.check();
            if (!this.asset(path))
                continue;
            await this.switchAssetToDocument(path);
            handled.add(path);
            this.pendingProcessed++;
        }
        for (const [path, size] of assets) {
            this.check();
            if (handled.has(path))
                continue;
            const doc = this.entry(path);
            if (doc && !(await this.switchDocumentToAsset(path, doc))) {
                handled.add(path);
                this.pendingProcessed++;
                continue;
            }
            await this.pushAsset(path, size);
            handled.add(path);
            this.pendingProcessed++;
        }
        for (const path of Object.keys(this.assetManifest.entries)) {
            this.check();
            if (handled.has(path) || documents.has(path) || assets.has(path))
                continue;
            await this.deleteAssetRemote(path);
            this.pendingProcessed++;
        }
        this.pending = Math.max(0, this.pendingTotal - this.pendingProcessed);
    }
    async syncAssets(signal, budgetMs) {
        const now = (this.options.now ?? Date.now)();
        const real = await realpath(this.root);
        // A separate asset lock serializes asset passes without blocking the document pass or heartbeat.
        return withAssetStateLock(stateDir(real), async () => {
            try {
                this.creds = await loadCredentials(this.root);
                await migrateLegacyState(stateDir(real), this.creds);
                this.selectState(workspaceStateDir(stateDir(real), this.creds));
                if (this.halted)
                    return this.status();
                this.manifest = await this.loadManifest();
                await this.loadAssets();
                this.workspace = { type: this.creds.workspaceType };
                this.signal = signal;
                this.deadline = Date.now() + (budgetMs ?? 300000);
                this.lastError = null;
                this.transportOk = true;
                this.pending = 0;
                this.pendingTotal = 0;
                this.pendingProcessed = 0;
                this.pulled = 0;
                this.pushed = 0;
                this.skipped = 0;
                this.phase = 'pull';
                this.assetBytes = 0;
                this.assetHeadSeq = 0;
                this.assetMode = 'sse';
                this.conflictCount = (await listConflicts(this.dir)).length;
                this.client = new TeamClient(this.creds.serverUrl, this.creds.key);
                this.assetClient = new AssetClient(this.creds.serverUrl, this.creds.key, this.creds.workspaceId);
                if (this.assetSchemaUnsupported || await this.schemaSupportsAssets() === false) {
                    this.assetSchemaUnsupported = true;
                    throw new TeamError('asset_unsupported');
                }
                await this.pullAssetFeed();
                this.phase = 'push';
                await this.pushAssets();
                this.phase = 'complete';
                this.lastSyncAt = now;
                this.halted = null;
                this.failures = 0;
                this.nextAttempt = 0;
                return this.status();
            }
            catch (error) {
                const te = error instanceof TeamError ? error : null;
                if (te && (te.status === 405 || te.status === 501 || te.code === 'asset_unsupported')) {
                    this.warn('asset endpoints are unsupported; local files kept');
                    this.lastError = 'asset_unsupported';
                    this.assetMode = 'unsupported';
                    this.phase = 'complete';
                    this.pending = Math.max(0, this.pendingTotal - this.pendingProcessed);
                    return this.status();
                }
                this.lastError = te ? (te.status === 410 ? 'workspace_archived' : te.code) : error instanceof Error && /busy|symlink|collision|local_changed/iu.test(error.message) ? error.message : 'local_sync_failed';
                this.transportOk = te?.code === 'budget_exhausted';
                if (this.dir) {
                    const conflicts = await listConflicts(this.dir).catch(() => null);
                    if (conflicts)
                        this.conflictCount = conflicts.length;
                }
                this.pending = Math.max(0, this.pendingTotal - this.pendingProcessed);
                if (te && (te.status === 401 || te.status === 403 || te.status === 410))
                    this.halted = this.lastError;
                if (te?.code === 'budget_exhausted') {
                    this.failures = 0;
                    this.nextAttempt = now;
                }
                else if (te && (te.code === 'network_unavailable' || te.status >= 500))
                    this.nextAttempt = now + Math.min(120000, 15000 * 2 ** Math.min(this.failures++, 3));
                return this.status();
            }
        });
    }
    async restoreAsset(path, version, signal, budgetMs) {
        const real = await realpath(this.root);
        return withStateLock(stateDir(real), async () => {
            await this.prepareMutation(real, signal, budgetMs, 'push');
            const baseline = this.asset(path);
            if (!baseline)
                throw new TeamError('asset_not_found', 404);
            const result = await this.assetClient.restoreAsset(path, version, {
                expectedVersion: baseline.version, clientId: this.options.clientId, deadline: this.deadline, signal: this.signal,
            });
            await this.downloadAssetVersion(path, result.version, result.hash, result.size);
            await this.saveAssets();
            this.phase = 'complete';
            return result;
        });
    }
    async resolveAssetConflictLocked(conflict, resolution) {
        this.check();
        const current = await this.currentAsset(conflict.path);
        const remoteVersion = current?.version ?? 0;
        if (remoteVersion !== conflict.remoteVersion) {
            const updated = await recordAssetConflict(this.dir, {
                path: conflict.path, kind: conflict.kind, localFile: null, localHash: conflict.localHash ?? null, localSize: conflict.localSize ?? null,
                remoteHash: current?.hash ?? null, remoteSize: current?.size ?? null, baseVersion: conflict.baseVersion, remoteVersion,
            });
            return { status: 'cloud_changed', path: updated.path, kind: updated.kind, fileKind: updated.fileKind, remoteVersion };
        }
        let action;
        try {
            action = resolveAssetConflict(conflict, resolution);
        }
        catch {
            throw new TeamError('invalid_resolution');
        }
        if (action === 'delete_local' && current && !current.deleted)
            throw new TeamError('cloud_not_deleted');
        if (action === 'download_asset') {
            if (!current || current.deleted) {
                await this.files.remove(conflict.path, conflict.localHash ?? undefined);
                this.removeAsset(conflict.path);
            }
            else
                await this.downloadAssetVersion(conflict.path, current.version, current.hash, current.size);
        }
        else if (action === 'delete_local') {
            await this.files.remove(conflict.path, conflict.localHash ?? undefined);
            this.removeAsset(conflict.path);
        }
        else if (action === 'delete_remote') {
            if (current && !current.deleted)
                await this.assetClient.deleteAsset(conflict.path, {
                    expectedVersion: current.version, clientId: this.options.clientId, deadline: this.deadline, signal: this.signal,
                });
            await this.files.remove(conflict.path, conflict.localHash ?? undefined);
            this.removeAsset(conflict.path);
        }
        else {
            const recovery = assetRecoveryFile(this.dir, conflict);
            if (recovery === null || conflict.localHash == null || conflict.localSize == null)
                throw new TeamError('recovery_missing');
            const localHash = conflict.localHash, localSize = conflict.localSize;
            const stream = createReadStream(recovery);
            const written = await this.files.writeStream(conflict.path, stream, { expectedHash: localHash, expectedSize: localSize, signal: this.signal })
                .catch((error) => { stream.destroy(); throw error; });
            const result = await this.assetClient.putAsset(conflict.path, recovery, {
                hash: localHash, size: localSize, mediaType: mediaTypeForPath(conflict.path),
                expectedVersion: current?.version ?? 0, clientId: this.options.clientId, deadline: this.deadline, signal: this.signal,
            });
            this.setAsset(conflict.path, result.version, written.hash, written.size, written.mtimeMs);
        }
        await this.saveAssets();
        await clearConflict(this.dir, conflict.path);
        this.conflictCount = (await listConflicts(this.dir)).length;
        return { status: 'resolved', path: conflict.path, resolution, remainingConflicts: this.conflictCount };
    }
    /** Read-only: how many local changes are waiting and how many conflicts are unresolved. */
    async inspect() {
        const dir = stateDir(await realpath(this.root));
        return withStateLock(dir, async () => {
            this.creds = await loadCredentials(this.root);
            await migrateLegacyState(dir, this.creds);
            this.selectState(workspaceStateDir(dir, this.creds));
            this.manifest = await this.loadManifest();
            await this.loadAssets();
            const scan = await scanSyncFiles(this.root);
            const assets = new Set(scan.assets.map((asset) => asset.path));
            let pending = 0;
            for (const path of new Set([...scan.files, ...Object.keys(this.manifest.entries)])) {
                if (assets.has(path) || this.asset(path))
                    continue;
                if (planPush(this.entry(path), hash(await this.files.read(path))).action !== 'noop')
                    pending++;
            }
            this.conflictCount = (await listConflicts(this.dir)).length;
            this.pending = pending;
            this.pendingTotal = pending;
            this.pendingProcessed = 0;
            return this.status();
        });
    }
    async sync(force = false, signal, budgetMs) {
        const now = (this.options.now ?? Date.now)();
        const real = await realpath(this.root);
        try {
            return await withStateLock(stateDir(real), async () => {
                this.creds = await loadCredentials(this.root);
                const nextDir = workspaceStateDir(stateDir(real), this.creds);
                this.selectState(nextDir);
                if (this.halted && !force)
                    return this.status();
                if (!force && now < this.nextAttempt)
                    return this.status();
                await migrateLegacyState(stateDir(real), this.creds);
                this.manifest = await this.loadManifest();
                await this.loadAssets();
                this.workspace = { type: this.creds.workspaceType };
                this.signal = signal;
                this.deadline = Date.now() + (budgetMs ?? this.options.budgetMs ?? 10000);
                this.lastError = null;
                this.transportOk = true;
                this.pending = 0;
                this.pendingTotal = 0;
                this.pendingProcessed = 0;
                this.pulled = 0;
                this.pushed = 0;
                this.skipped = 0;
                this.phase = 'pull';
                const preexistingConflicts = new Set((await listConflicts(this.dir)).map(conflict => conflict.path));
                this.conflictCount = preexistingConflicts.size;
                this.client = new TeamClient(this.creds.serverUrl, this.creds.key);
                this.assetClient = new AssetClient(this.creds.serverUrl, this.creds.key, this.creds.workspaceId);
                await this.pull();
                this.phase = 'push';
                await this.push();
                await this.reconcileConvergedConflicts(preexistingConflicts);
                this.phase = 'complete';
                this.lastSyncAt = now;
                this.lastError = null;
                this.halted = null;
                this.failures = 0;
                this.nextAttempt = 0;
                return this.status();
            });
        }
        catch (error) {
            const te = error instanceof TeamError ? error : null;
            this.lastError = te ? (te.status === 410 ? 'workspace_archived' : te.code) : error instanceof Error && /busy|symlink|collision|local_changed/iu.test(error.message) ? error.message : 'local_sync_failed';
            this.transportOk = te?.code === 'budget_exhausted';
            if (this.dir) {
                const conflicts = await listConflicts(this.dir).catch(() => null);
                if (conflicts)
                    this.conflictCount = conflicts.length;
            }
            this.pending = Math.max(0, this.pendingTotal - this.pendingProcessed);
            if (te && (te.status === 401 || te.status === 403 || te.status === 410))
                this.halted = this.lastError;
            if (te?.code === 'budget_exhausted') {
                // Budget exhaustion is progress, not a transport failure: resume on the next tick.
                this.failures = 0;
                this.nextAttempt = now;
            }
            else if (te && (te.code === 'network_unavailable' || te.status >= 500)) {
                this.nextAttempt = now + Math.min(120000, 15000 * 2 ** Math.min(this.failures++, 3));
            }
            return this.status();
        }
    }
}
