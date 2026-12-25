import { randomUUID } from "node:crypto";
import { cp, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { buildIdentity } from "../build-info.js";
import { stateHome } from "./device-state.js";
import { definition, launchAgents, managedState, queryJob, renderLaunchdPlist, withLifecycleLock } from "./launchd.js";
import { ownerAlive, readOwner } from "./owner-lock.js";
import { freshHeartbeat, readSyncdState, syncdPaths, syncdProcessAlive } from "./syncd.js";
async function exists(path) {
    try {
        await lstat(path);
        return true;
    }
    catch (error) {
        if (error.code === "ENOENT")
            return false;
        throw error;
    }
}
async function writeDefinition(path, xml) {
    if (xml === null)
        return rm(path, { force: true });
    const temp = `${path}.${randomUUID()}`;
    try {
        await writeFile(temp, xml, { flag: "wx", mode: 0o644 });
        await rename(temp, path);
    }
    finally {
        await rm(temp, { force: true });
    }
}
async function waitFor(check, timeout, failure) {
    const end = performance.now() + timeout;
    do {
        if (await check())
            return;
        await delay(150);
    } while (performance.now() < end);
    throw new Error(failure);
}
/** Never signal a PID from disk. A detached worker, partial lock or unknown owner
 * blocks replacement until the operator resolves it. */
async function workerGone(env) {
    const paths = syncdPaths(env);
    const owner = await readOwner(paths.lock);
    if (owner ? ownerAlive(owner) : await exists(paths.lock))
        return false;
    const state = await readSyncdState(env);
    return state ? !syncdProcessAlive(state.pid, state.pidStartedAt) : !await exists(paths.state);
}
export async function changeMacService(action, options, stable) {
    const { env, exec, nodePath, scriptPath, timeoutMs = 15_000 } = options;
    const root = stateHome(env);
    const [main, watch] = launchAgents(env, options.uid);
    const agents = [main, watch];
    const runtime = join(root, "runtime");
    const dist = resolve(stable, "../../..");
    const run = (...args) => exec("launchctl", args, { env });
    const job = (agent) => queryJob(agent, exec, env);
    const load = (agent) => run("bootstrap", agent.domain, agent.path);
    const unload = async (agent) => {
        const current = await job(agent);
        if (!current)
            return;
        run("bootout", agent.target);
        await waitFor(async () => !(await job(agent)) && (!current.pid || !syncdProcessAlive(current.pid)), timeoutMs, `Could not confirm ${agent.target} stopped; service files retained`);
    };
    const ready = async (build, start, oldToken) => {
        const state = await managedState(env, (await job(main))?.pid ?? null, build);
        return !!state && state.token !== oldToken && state.startedAt >= start && freshHeartbeat(state);
    };
    const stopped = () => waitFor(() => workerGone(env), timeoutMs, "Cannot confirm syncd stopped; check the singleton lock and detached workers");
    const result = (installed) => ({
        ok: true, platform: "darwin", manager: "launchd", label: main.label, configPath: main.path,
        scriptPath: installed ? stable : scriptPath, action: installed ? "installed" : "uninstalled",
        detail: installed ? `Confirmed fresh heartbeat for ${main.label}; registered ${watch.label}` : `Stopped and removed ${main.label} and ${watch.label}`,
    });
    // Reject foreign files even before creating the lock directory. Check again under lock.
    for (const agent of agents)
        await definition(agent, env);
    return withLifecycleLock(env, async () => {
        const previous = [];
        for (const agent of agents)
            previous.push({ agent, xml: await definition(agent, env), loaded: Boolean(await job(agent)) });
        const before = await readSyncdState(env);
        const oldWorker = action === "install" && before && previous[0].loaded ? await managedState(env, (await job(main))?.pid ?? null, before) : null;
        const id = randomUUID();
        const staging = `${dist}.new-${id}`;
        const backup = `${dist}.old-${id}`;
        const copy = action === "install" && scriptPath !== stable && options.distDir !== null;
        let backedUp = false, swapped = false, changed = false;
        let loading = false;
        try {
            if (copy) {
                const source = options.distDir ?? resolve(scriptPath, "../../..");
                if (!options.distDir && !scriptPath.endsWith(join("dist", "runtime", "workbench", "syncd.js"))) {
                    throw new Error("macOS service requires a compiled dist/runtime/workbench/syncd.js");
                }
                await mkdir(dirname(dist), { recursive: true, mode: 0o700 });
                await cp(source, staging, { recursive: true });
            }
            if (action === "install") {
                for (const agent of agents)
                    await lstat(join(copy ? staging : dist, "runtime", "workbench", `${agent.entry}.js`));
                await mkdir(syncdPaths(env).dir, { recursive: true, mode: 0o700 });
            }
            await unload(watch);
            await unload(main);
            await stopped();
            if (action === "uninstall") {
                if (!previous.some(entry => entry.xml))
                    return result(false);
                for (const agent of [watch, main])
                    await rm(agent.path, { force: true });
                await rm(runtime, { recursive: true, force: true });
                return result(false);
            }
            if (copy) {
                if (await exists(dist)) {
                    await rename(dist, backup);
                    backedUp = true;
                }
                await rename(staging, dist);
                swapped = true;
            }
            changed = true;
            for (const agent of agents) {
                await writeDefinition(agent.path, renderLaunchdPlist({
                    label: agent.label, nodePath, stateRoot: root, pathEnv: env.PATH,
                    scriptPath: join(dirname(stable), `${agent.entry}.js`),
                    watchdogDir: env.VIBE_WORKBENCH_LAUNCHD_DIR ? dirname(agent.path) : undefined,
                    logPath: join(syncdPaths(env).dir, agent === main ? "launchd.log" : "watchdog.log"),
                }));
            }
            const oldToken = before?.token;
            const start = Date.now();
            loading = true;
            load(main);
            await waitFor(() => ready(buildIdentity(), start, oldToken), timeoutMs, `No verified new heartbeat for ${main.label}; see ${syncdPaths(env).log} and launchd.log`);
            load(watch);
            if (!await job(watch) || !await ready(buildIdentity(), start, oldToken)) {
                throw new Error(`Could not verify both ${main.label} and ${watch.label}`);
            }
        }
        catch (error) {
            if (action === "uninstall")
                throw error;
            const failures = [];
            const attempt = async (step) => {
                try {
                    await step();
                }
                catch (e) {
                    failures.push(String(e));
                }
            };
            if (loading) {
                // Try both independently; never swap files underneath an unconfirmed job.
                for (const agent of [watch, main])
                    await attempt(() => unload(agent));
                await attempt(stopped);
            }
            if (!failures.length)
                await attempt(async () => {
                    if (swapped)
                        await rm(dist, { recursive: true, force: true });
                    if (backedUp)
                        await rename(backup, dist);
                });
            if (!failures.length) {
                for (const { agent, xml, loaded } of previous)
                    await attempt(async () => {
                        if (changed)
                            await writeDefinition(agent.path, xml);
                        if (!loaded || await job(agent))
                            return;
                        if (agent === main)
                            await stopped();
                        const start = Date.now();
                        load(agent);
                        if (!await job(agent))
                            throw new Error(`Failed to reload ${agent.label}`);
                        if (agent === main && oldWorker) {
                            await waitFor(() => ready(oldWorker, start, oldWorker.token), timeoutMs, "Previous worker heartbeat not restored");
                        }
                    });
            }
            if (failures.length) {
                const recovery = join(runtime, `recovery-${id}`);
                await attempt(async () => {
                    await mkdir(recovery, { recursive: true, mode: 0o700 });
                    for (const { agent, xml } of previous)
                        if (xml)
                            await writeFile(join(recovery, `${agent.label}.plist`), xml, { mode: 0o600 });
                });
                throw new Error(`${error}; rollback incomplete: ${failures.join("; ")}; inspect ${recovery} and ${backup} before retrying`);
            }
            throw error;
        }
        finally {
            if (copy)
                await rm(staging, { recursive: true, force: true });
        }
        if (backedUp)
            await rm(backup, { recursive: true, force: true });
        return result(true);
    });
}
