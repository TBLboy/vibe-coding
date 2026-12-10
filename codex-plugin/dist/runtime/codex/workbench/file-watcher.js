import { existsSync, watch } from "node:fs";
import { join } from "node:path";
import { PROJECT_SKILL_ROOT } from "../../../shared/team-contracts/layout.js";
const normalize = (value) => value.replaceAll("\\", "/");
/** Files owned by the sync engine itself must never feed back as user edits. */
function ignored(relative) {
    const path = normalize(relative);
    return path === ".vibe/.sync"
        || path.startsWith(".vibe/.sync/")
        || path.split("/").some((part) => part.startsWith(".tmp-"));
}
/**
 * Low-latency trigger only. The daemon's 10-second periodic sync remains the
 * reliability path when recursive watch is unsupported, drops events, or fails.
 */
export function createFileWatcher(options) {
    const { root, onChange, onError } = options;
    const watchFactory = options.watchFactory ?? watch;
    const watchers = [];
    let state = "closed";
    const fail = (error) => {
        state = "degraded";
        try {
            onError?.(error);
        }
        catch { /* diagnostics must not stop the worker */ }
    };
    const notify = () => {
        try {
            onChange(Date.now());
        }
        catch (error) {
            fail(error);
        }
    };
    const add = (path, recursive, filter) => {
        try {
            const watcher = watchFactory(path, { recursive, persistent: true }, (_event, filename) => {
                if (filename !== null && filter && !filter(normalize(String(filename))))
                    return;
                if (filename !== null && ignored(String(filename)))
                    return;
                notify();
            });
            watcher.on("error", fail);
            watchers.push(watcher);
        }
        catch (error) {
            if (error?.code !== "ENOENT")
                fail(error);
        }
    };
    return {
        get state() { return state; },
        start() {
            if (state !== "closed")
                return;
            state = "active";
            if (existsSync(join(root, ".vibe")))
                add(join(root, ".vibe"), true);
            if (existsSync(join(root, PROJECT_SKILL_ROOT)))
                add(join(root, PROJECT_SKILL_ROOT), true);
            // Watch the project root non-recursively so creation/deletion of AGENTS.md
            // is observed without turning the whole repository into an event source.
            add(root, false, (name) => name === "AGENTS.md");
            if (watchers.length === 0)
                state = "degraded";
        },
        close() {
            state = "closed";
            for (const watcher of watchers.splice(0)) {
                try {
                    watcher.close();
                }
                catch { /* already closed */ }
            }
        },
    };
}
