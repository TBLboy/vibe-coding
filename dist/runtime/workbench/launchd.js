import { acquireOwnerLock, readOwner, releaseOwnerLock } from "./owner-lock.js";
import { processStartIdentity } from "./process-identity.js";
import { readSyncdState, syncdPaths } from "./syncd.js";
import { buildIdentity } from "../build-info.js";
import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { stateHome } from "./device-state.js";
import { digestId } from "./paths.js";
export const MACOS_SERVICE_LABEL = "com.vibe-coding.codex.syncd";
export function macOsPlistPath(env = process.env) {
    const overrideDir = env.VIBE_WORKBENCH_LAUNCHD_DIR?.trim();
    const dir = overrideDir ? resolve(overrideDir) : join(homedir(), "Library", "LaunchAgents");
    // A temporary directory alone does not isolate labels in a shared GUI domain.
    const suffix = overrideDir ? `.test-${digestId(stateHome(env))}` : "";
    return join(dir, `${MACOS_SERVICE_LABEL}${suffix}.plist`);
}
function xmlEscape(value) {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&apos;");
}
export function renderLaunchdPlist(input) {
    const label = input.label ?? MACOS_SERVICE_LABEL;
    const programArgs = input.scriptPath.endsWith(".ts")
        ? [input.nodePath, "--experimental-strip-types", input.scriptPath, "--state-root", input.stateRoot]
        : [input.nodePath, input.scriptPath, "--state-root", input.stateRoot];
    const envPairs = [
        ["VIBE_WORKBENCH_SYNCD_MANAGED", "launchd"],
    ];
    if (input.watchdogDir)
        envPairs.push(["VIBE_WORKBENCH_LAUNCHD_DIR", input.watchdogDir]);
    if (input.pathEnv)
        envPairs.push(["PATH", input.pathEnv]);
    const argsXml = programArgs.map(arg => `    <string>${xmlEscape(arg)}</string>`).join("\n");
    const envXml = envPairs.map(([k, v]) => `    <key>${xmlEscape(k)}</key>\n    <string>${xmlEscape(v)}</string>`).join("\n");
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0">',
        "<dict>",
        "  <key>Label</key>",
        `  <string>${xmlEscape(label)}</string>`,
        "  <key>ProgramArguments</key>",
        "  <array>",
        argsXml,
        "  </array>",
        "  <key>EnvironmentVariables</key>",
        "  <dict>",
        envXml,
        "  </dict>",
        ...(label.endsWith(".watchdog") ? [
            "  <key>StartInterval</key>",
            "  <integer>60</integer>",
        ] : [
            "  <key>RunAtLoad</key>",
            "  <true/>",
            "  <key>KeepAlive</key>",
            "  <dict>",
            "    <key>SuccessfulExit</key>",
            "    <false/>",
            "  </dict>",
            "  <key>ThrottleInterval</key>",
            "  <integer>5</integer>",
        ]),
        "  <key>StandardOutPath</key>",
        `  <string>${xmlEscape(input.logPath)}</string>`,
        "  <key>StandardErrorPath</key>",
        `  <string>${xmlEscape(input.logPath)}</string>`,
        "</dict>",
        "</plist>",
        "",
    ].join("\n");
}
/** Every `<string>` of ProgramArguments, in order: [interpreter, script, ...arguments]. */
export function parseLaunchdProgramArguments(plistXml) {
    const match = plistXml.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/u);
    if (!match)
        return [];
    return [...match[1].matchAll(/<string>([^<]*)<\/string>/gu)].map(m => m[1].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&"));
}
export function parseLaunchdScriptPath(plistXml) {
    return parseLaunchdProgramArguments(plistXml).find(item => item.endsWith("syncd.js") || item.endsWith("syncd.ts")) ?? null;
}
export function parseLaunchdLabel(plistXml) {
    return plistXml.match(/<key>Label<\/key>\s*<string>([^<]*)<\/string>/u)?.[1] ?? null;
}
export function launchAgents(env, uid = process.getuid?.()) {
    if (uid === undefined)
        throw new Error("Missing launchd GUI user");
    const path = macOsPlistPath(env);
    const main = basename(path, ".plist");
    const domain = `gui/${uid}`;
    const agent = (label, entry) => ({
        label, path: join(dirname(path), `${label}.plist`), domain, target: `${domain}/${label}`, entry,
    });
    return [agent(main, "syncd"), agent(`${main}.watchdog`, "mac-watchdog")];
}
/** Accept only the generated argument layout, including the explicit device root. */
export async function definition(agent, env) {
    let xml;
    try {
        xml = await readFile(agent.path, "utf8");
    }
    catch (error) {
        if (error.code === "ENOENT")
            return null;
        throw error;
    }
    const args = parseLaunchdProgramArguments(xml);
    const root = stateHome(env);
    const script = args[1] ?? "";
    const rel = relative(join(root, "runtime"), script);
    if (parseLaunchdLabel(xml) !== agent.label || args.length !== 4 || !isAbsolute(args[0]) ||
        !isAbsolute(script) || isAbsolute(rel) || rel.startsWith("..") || basename(script) !== `${agent.entry}.js` ||
        args[2] !== "--state-root" || args[3] !== root) {
        throw new Error(`${agent.path} belongs to another installation and was left untouched`);
    }
    return xml;
}
/** A missing job is distinct from a permission error or an unrecognized print format. */
export async function queryJob(agent, exec, env) {
    let output;
    try {
        output = exec("launchctl", ["print", agent.target], { env });
    }
    catch (error) {
        const e = error;
        if (e.status && String(e.stderr).includes(`Could not find service "${agent.label}"`))
            return null;
        throw error;
    }
    const xml = await definition(agent, env);
    const path = output.match(/^\s*path = (.+)$/mu)?.[1]?.trim();
    const args = output.match(/^\s*arguments = \{\s*\n([\s\S]*?)^\s*\}\s*$/mu)?.[1]?.trim().split(/\r?\n/u).map(s => s.trim());
    if (!xml || !path || await realpath(path) !== await realpath(agent.path) ||
        JSON.stringify(args) !== JSON.stringify(parseLaunchdProgramArguments(xml))) {
        throw new Error(`Cannot verify launchd ownership of ${agent.target}; refusing to change it`);
    }
    const pid = Number(output.match(/^\s*pid = (\d+)\s*$/mu)?.[1]);
    return { pid: Number.isSafeInteger(pid) && pid > 0 ? pid : null };
}
/** All mutators (including the short-lived watchdog) serialize on the same plist lock, even across CODEX_HOME values. */
export async function withLifecycleLock(env, action) {
    const plist = macOsPlistPath(env);
    const path = join(dirname(plist), `.${basename(plist)}.lock`);
    const owner = await acquireOwnerLock(path, false);
    if (!owner)
        throw new Error("launchd lifecycle operation already in progress");
    try {
        return await action();
    }
    finally {
        await releaseOwnerLock(path, owner.token);
    }
}
export async function managedState(env, pid, build = buildIdentity()) {
    if (!pid)
        return null;
    const state = await readSyncdState(env);
    if (!state || state.pid !== pid || !state.pidStartedAt || state.managedBy !== "launchd" || state.state !== "running" ||
        state.version !== build.version || state.buildHash !== build.buildHash || !Number.isFinite(state.heartbeatAt) ||
        !Number.isFinite(state.startedAt) || state.heartbeatAt < state.startedAt)
        return null;
    const owner = await readOwner(syncdPaths(env).lock);
    if (owner?.pid !== pid || owner.token !== state.token || owner.startedAt !== state.startedAt ||
        owner.pidStartedAt !== state.pidStartedAt || processStartIdentity(pid) !== state.pidStartedAt)
        return null;
    return state;
}
