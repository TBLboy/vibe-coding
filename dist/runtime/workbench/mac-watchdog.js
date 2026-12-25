import { execFileSync } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { launchAgents, managedState, queryJob, withLifecycleLock } from "./launchd.js";
import { readJsonFile, writeJsonFile } from "./paths.js";
import { freshHeartbeat, syncdPaths } from "./syncd.js";
/** Only a repeated, unchanged heartbeat of the same verified generation is actionable.
 * A missed interval or clock jump restarts sampling after a wake grace period. */
export function sample(previous, state, now) {
    const gap = previous && (now < previous.checkedAt || now - previous.checkedAt > 90_000);
    const next = {
        checkedAt: now,
        graceUntil: gap ? now + 120_000 : previous?.graceUntil ?? 0,
        attempts: (previous?.attempts ?? []).filter(at => now - at < 600_000),
    };
    if (!state || state.state !== "running" || !Number.isFinite(state.heartbeatAt) || state.heartbeatAt > now ||
        state.heartbeatAt < state.startedAt || freshHeartbeat(state, now) || now < next.graceUntil)
        return { next };
    const last = previous?.suspect;
    if (!last || last.token !== state.token || last.heartbeatAt !== state.heartbeatAt) {
        next.suspect = { token: state.token, heartbeatAt: state.heartbeatAt, since: now };
        return { next };
    }
    if (now - last.since < 50_000) {
        next.suspect = last;
        return { next };
    }
    if (next.attempts.length >= 3)
        return { next, action: "rate-limited" };
    return { next, action: "restart" };
}
export async function checkWatchdog(env, exec, uid, clock = Date.now) {
    const now = clock();
    const [main, watch] = launchAgents(env, uid);
    return withLifecycleLock(env, async () => {
        const path = join(syncdPaths(env).dir, "watchdog.json");
        const previous = await readJsonFile(path);
        const probe = async () => {
            if ((await queryJob(watch, exec, env))?.pid !== process.pid)
                return null;
            return managedState(env, (await queryJob(main, exec, env))?.pid ?? null);
        };
        const state = await probe();
        const { next, action } = sample(previous, state, now);
        if (action !== "restart")
            await writeJsonFile(path, next);
        if (action === "rate-limited")
            throw new Error(`${main.target}: watchdog recovery limit reached (3/10 min)`);
        if (!state || action !== "restart")
            return false;
        // Reserve before the final probe so there is no filesystem write between
        // confirming this generation and asking launchd to replace it by label.
        next.attempts.push(now);
        await writeJsonFile(path, next);
        let latest;
        try {
            latest = await probe();
        }
        catch (error) {
            next.attempts.pop();
            await writeJsonFile(path, next);
            throw error;
        }
        // Sleep can interrupt a check, not just the interval between checks.
        const finalTime = clock();
        if (finalTime < now || finalTime - (previous?.checkedAt ?? now) > 90_000) {
            next.attempts.pop();
            await writeJsonFile(path, { ...next, checkedAt: finalTime, graceUntil: finalTime + 120_000 });
            return false;
        }
        if (!latest || latest.token !== state.token || latest.pid !== state.pid || latest.heartbeatAt !== state.heartbeatAt || freshHeartbeat(latest, finalTime)) {
            next.attempts.pop();
            await writeJsonFile(path, next);
            return false;
        }
        exec("launchctl", ["kickstart", "-k", main.target], { env });
        return true;
    });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const [flag, root] = process.argv.slice(2);
        if (process.platform !== "darwin" || process.env.VIBE_WORKBENCH_SYNCD_MANAGED !== "launchd" ||
            flag !== "--state-root" || !root || !isAbsolute(root))
            throw new Error("Expected a managed macOS LaunchAgent and absolute state root");
        const env = { ...process.env, VIBE_STATE_HOME: root };
        if (await checkWatchdog(env, (file, args) => execFileSync(file, args, { env, encoding: "utf8", timeout: 15_000, stdio: "pipe" }))) {
            console.warn(`${new Date().toISOString()} requested launchd restart after stalled heartbeat`);
        }
    }
    catch (error) {
        console.error(`${new Date().toISOString()} watchdog failed: ${error}`);
        process.exitCode = 1;
    }
}
