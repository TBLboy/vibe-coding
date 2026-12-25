import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { VibeCliError, errorMessage } from "./errors.js";
import { applyProjectInit, checkRequirementsIndex, inspectProject, prepareProjectInit } from "./project.js";
import { asciiJson, readHookPayload, sessionStart } from "./session-start.js";
import { applyReview, getTask, startTask, transitionTaskCli } from "./task.js";
import { workbenchOperation } from "./workbench/api.js";
/** Must equal the version in .codex-plugin/plugin.json and package.json; the build checks it. */
const VERSION = "1.0.0";
const OPTIONAL_INPUT_COMMANDS = new Set([
    "workbench.status",
    "workbench.doctor",
    "workbench.service-install",
    "workbench.service-uninstall",
]);
const TASK_ACTIONS = new Set(["start", "get", "transition", "apply-review"]);
const WORKBENCH_ACTIONS = new Set([
    "connect", "status", "sync", "conflicts", "resolve", "resolve-batch", "disconnect", "doctor", "service-install", "service-uninstall",
]);
const PROJECT_ACTIONS = new Set(["inspect", "check-index", "prepare-init", "apply-init"]);
export function cliHelp() {
    return [
        `Vibe Coding CLI ${VERSION} for Codex`,
        "",
        "Usage:",
        '  node scripts/vibe.mjs <group> <command> [--input <json-file> | --input -]',
        "  node scripts/vibe.mjs --version | --help",
        "",
        "Commands (input is one JSON object; `--input -` reads it from stdin):",
        "  project inspect        {workspaceRoot}                                  Project and memory-root status",
        "  project check-index    {workspaceRoot}                                  Requirements index consistency (missing/orphan rows, broken table, duplicate ids)",
        "  project prepare-init   {workspaceRoot, template?}                       Preview the .vibe/ + AGENTS.md initialization",
        "  project apply-init     {workspaceRoot, previewToken, userApproved, template?}  Apply a previewed initialization",
        "  task start             {workspaceRoot, task}                            Start a Vibe Task",
        "  task get               {workspaceRoot, taskId}                          Read a Vibe Task and its ownership",
        "  task transition        {workspaceRoot, taskId, expectedTaskDigest, ...}  Move a Vibe Task through its state machine",
        "  task apply-review      {workspaceRoot, taskId, expectedTaskDigest, reviewerAgentId, reviewedTaskDigest, reviewedEvidenceDigest, review}",
        "  workbench connect      {workspaceRoot, serverUrl?, key?, budgetMs?, assetBudgetMs?}  Bind this project and sync documents + assets once",
        "  workbench sync         {workspaceRoot, budgetMs?, assetBudgetMs?}       Sync documents and assets now",
        "  workbench conflicts    {workspaceRoot}                                  List unresolved conflicts",
        "  workbench resolve      {workspaceRoot, path, resolution, content?}      Resolve one conflict",
        "  workbench resolve-batch{workspaceRoot, conflicts[]}                     Resolve several conflicts",
        "  workbench disconnect   {workspaceRoot}                                  Unbind this project and stop syncing it",
        "  workbench status       [workspaceRoot]                                  Sync status (no input needed)",
        "  workbench doctor       [workspaceRoot]                                  Diagnose sync (no input needed)",
        "  workbench service-install                                                 Register and start the OS sync service (no input needed)",
        "  workbench service-uninstall                                               Stop and remove the OS sync service (no input needed)",
        "  hook session-start     hook payload on stdin                             SessionStart hook: prints the session protocol for Vibe projects",
        "",
        "Output: stdout is one JSON line ({ok:true, command, ...}). On failure stderr holds `CODE: message`,",
        "stdout holds {ok:false, code, message, ...} and the exit code is 2-5.",
        "",
        "Environment:",
        "  WORKBENCH_URL, WORKBENCH_KEY                 Defaults for connect. A Key the user provides may be used once; never write it to .vibe/, a Task, a log or a reply.",
        "  VIBE_STATE_HOME                              Device state root. Default: <CODEX_HOME or ~/.codex>/vibe-worklog",
        "  CODEX_HOME                                   Where the default state root lives",
        "  VIBE_WORKBENCH_LAUNCHD_DIR                   Isolated launchd plist directory and test labels (use a separate VIBE_STATE_HOME)",
        "  VIBE_WORKBENCH_SYNCD_SCRIPT                  Entry script of the sync service (diagnostics and tests)",
        "  VIBE_WORKBENCH_CONNECT_BUDGET_MS             Connect budget in ms (default 120000)",
        "  VIBE_WORKBENCH_SYNC_BUDGET_MS                Sync budget in ms (default 120000)",
        "  VIBE_WORKBENCH_RESOLVE_BUDGET_MS             Resolve budget in ms (default 60000)",
        "  VIBE_WORKBENCH_SYNC_INTERVAL_MS              Polling interval of the sync service in ms (default 10000)",
        "  VIBE_WORKBENCH_RECONCILE_INTERVAL_MS         Full reconciliation interval in ms (default 300000)",
        "  VIBE_WORKBENCH_DEBOUNCE_MS                   Local change debounce in ms (default 2000)",
        "  VIBE_WORKBENCH_DAEMON_BUDGET_MS              Document sync budget of the sync service in ms (default 30000)",
        "  VIBE_ASSET_BUDGET_MS                         Asset pass budget for CLI and sync service in ms (default 300000)",
        "  VIBE_SYNCD_LAUNCHER                          Set by the generated Windows launcher: syncd exits when its wscript parent ends",
    ].join("\n");
}
function parseArgs(argv) {
    if (argv.includes("--version") || argv.includes("-v"))
        return { versionOnly: true };
    const group = argv[0];
    const action = argv[1];
    const known = (group === "project" && PROJECT_ACTIONS.has(action))
        || (group === "task" && TASK_ACTIONS.has(action))
        || (group === "workbench" && WORKBENCH_ACTIONS.has(action))
        || (group === "hook" && action === "session-start");
    if (!known) {
        throw new VibeCliError("INVALID_INPUT", `Unsupported command: ${[group, action].filter(Boolean).join(".") || "(none)"}; run --help for the command list`);
    }
    const command = `${group}.${action}`;
    const inputIndex = argv.indexOf("--input");
    if (inputIndex < 0 || !argv[inputIndex + 1]) {
        if (OPTIONAL_INPUT_COMMANDS.has(command) || command === "hook.session-start") {
            return { versionOnly: false, command, inputPath: null };
        }
        throw new VibeCliError("INVALID_INPUT", "--input <json-file> or --input - is required");
    }
    return { versionOnly: false, command, inputPath: argv[inputIndex + 1] };
}
async function readStdin() {
    try {
        return readFileSync(0, "utf8");
    }
    catch {
        return "";
    }
}
async function readInput(path, emptyAllowed) {
    if (!path)
        return {};
    if (path === "-") {
        const stdinText = await readStdin();
        if (!stdinText.trim() && emptyAllowed)
            return {};
        return parseInput(stdinText);
    }
    let text;
    try {
        text = await readFile(path, "utf8");
    }
    catch (error) {
        throw new VibeCliError("INVALID_INPUT", `Unable to read input JSON: ${errorMessage(error)}`);
    }
    return parseInput(text);
}
function parseInput(text) {
    try {
        const value = JSON.parse(text);
        if (!value || typeof value !== "object" || Array.isArray(value))
            throw new Error("input must be an object");
        return value;
    }
    catch (error) {
        throw new VibeCliError("INVALID_INPUT", `Unable to read input JSON: ${errorMessage(error)}`);
    }
}
function success(command, data = {}) {
    return { ok: true, command, ...data };
}
async function run(command, input) {
    switch (command) {
        case "project.inspect":
            return inspectProject(String(input.workspaceRoot ?? ""));
        case "project.check-index":
            return checkRequirementsIndex(String(input.workspaceRoot ?? ""));
        case "project.prepare-init":
            return prepareProjectInit(String(input.workspaceRoot ?? ""), String(input.template ?? "engineering-dev"));
        case "project.apply-init":
            return applyProjectInit({
                workspaceRoot: String(input.workspaceRoot ?? ""),
                previewToken: String(input.previewToken ?? ""),
                userApproved: input.userApproved === true,
                template: typeof input.template === "string" ? input.template : undefined,
            });
        case "task.start":
            return startTask(input);
        case "task.get":
            return getTask(input);
        case "task.transition":
            return transitionTaskCli(input);
        case "task.apply-review":
            return applyReview(input);
        case "workbench.status":
        case "workbench.doctor":
        case "workbench.service-install":
        case "workbench.service-uninstall":
            return workbenchOperation(command.slice("workbench.".length), input);
        default: {
            const group = command.split(".")[0];
            if (group === "workbench")
                return workbenchOperation(command.slice("workbench.".length), input);
            throw new VibeCliError("INVALID_INPUT", `Unsupported command: ${command}`);
        }
    }
}
export async function main(argv) {
    let command = "unknown";
    try {
        if (argv.includes("--help") || argv.includes("-h")) {
            process.stdout.write(`${cliHelp()}\n`);
            return 0;
        }
        const parsed = parseArgs(argv);
        if (parsed.versionOnly) {
            process.stdout.write(`${JSON.stringify({ ok: true, command: "version", version: VERSION })}\n`);
            return 0;
        }
        command = parsed.command;
        if (command === "hook.session-start") {
            // Fail open: a broken hook must never break the session, so errors go to stderr and exit code stays 0.
            const output = await sessionStart(await readHookPayload());
            if (output)
                process.stdout.write(`${asciiJson(output)}\n`);
            return 0;
        }
        const input = await readInput(parsed.inputPath, OPTIONAL_INPUT_COMMANDS.has(command));
        const result = await run(command, input);
        process.stdout.write(`${JSON.stringify(success(command, result))}\n`);
        return 0;
    }
    catch (error) {
        const cliError = error instanceof VibeCliError
            ? error
            : new VibeCliError("INTERNAL_ERROR", errorMessage(error), 5);
        if (command === "hook.session-start") {
            process.stderr.write(`Vibe session-start hook skipped: ${cliError.message}\n`);
            return 0;
        }
        const result = {
            ok: false,
            command,
            code: cliError.code,
            message: cliError.message,
            ...(cliError.details && typeof cliError.details === "object" ? cliError.details : {}),
        };
        process.stderr.write(`${cliError.code}: ${cliError.message}\n`);
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return cliError.exitCode;
    }
}
