import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { parseManifest, serializeManifest, hashContent } from "../../shared/team-contracts/manifest.js";
import { validateChanges } from "../../shared/team-contracts/change-feed.js";
import { validateSyncPath } from "../../shared/team-contracts/layout.js";
import { loadCredentials } from "./binding.js";
import { stateDir, workspaceStateDir, migrateLegacyState, withStateLock } from "./device-state.js";
import { SafeFiles } from "./files.js";
import { TeamClient, TeamError, object } from "./client.js";
import { decodeText, validText } from "../../shared/team-contracts/limits.js";
import { scanSyncFiles, MAX_SYNC_BYTES } from "./scan.js";
import { planPull, planPush } from "./sync-plan.js";
import { clearConflict, getConflict, listConflicts, recordConflict, preserveRecovery } from "./conflicts.js";
const hash = (b) => (b === null ? null : hashContent(b));
// Keep each page small enough to return and checkpoint within the daemon budget.
// Workbench includes document bytes in change-feed pages; 200 records can exceed
// both the client response cap and a short sync budget on a remote tunnel.
const PULL_BATCH_LIMIT = 25;
/** Two-way sync of AGENTS.md and .vibe/ against one workspace. Device state (manifest, conflicts, Key) lives outside the project. */
export class TeamMirror {
    root;
    files;
    options;
    workspace = null;
    manifest = { schemaVersion: 1, cursor: 0, entries: {} };
    creds = null;
    client = null;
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
        };
    }
    warn(m) { this.warnings.add(m); if (this.warnings.size > 100)
        this.warnings.delete(this.warnings.values().next().value); }
    check() { if (this.signal?.aborted || Date.now() >= this.deadline)
        throw new TeamError('budget_exhausted'); }
    entry(path) { return Object.hasOwn(this.manifest.entries, path) ? this.manifest.entries[path] : undefined; }
    setEntry(path, version, h) {
        if (h === null)
            delete this.manifest.entries[path];
        else
            Object.defineProperty(this.manifest.entries, path, { value: { version, hash: h }, enumerable: true, configurable: true, writable: true });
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
        const candidates = [...new Set([...scan.files, ...Object.keys(this.manifest.entries)])].sort();
        const jobs = [];
        for (const path of candidates) {
            this.check();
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
        this.signal = signal;
        this.deadline = Date.now() + (budgetMs ?? this.options.budgetMs ?? 60000);
        this.client = new TeamClient(this.creds.serverUrl, this.creds.key);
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
    /** Read-only: how many local changes are waiting and how many conflicts are unresolved. */
    async inspect() {
        const dir = stateDir(await realpath(this.root));
        return withStateLock(dir, async () => {
            this.creds = await loadCredentials(this.root);
            await migrateLegacyState(dir, this.creds);
            this.selectState(workspaceStateDir(dir, this.creds));
            this.manifest = await this.loadManifest();
            const scan = await scanSyncFiles(this.root);
            let pending = 0;
            for (const path of new Set([...scan.files, ...Object.keys(this.manifest.entries)])) {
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
