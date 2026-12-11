import { readFile } from "node:fs/promises";
import { VibeCliError, errorMessage } from "./errors.js";
import { applyProjectInit, inspectProject, prepareProjectInit } from "./project.js";
import { applyReview, getTask, startTask, transitionTaskCli } from "./task.js";
import { workbenchHelp, workbenchOperation } from "./workbench/api.js";
import { loadBinding } from "./workbench/binding.js";
import { registerWorkspace } from "./workbench/registry.js";
import { ensureSyncd } from "./workbench/syncd.js";
import { resolveProjectRoot } from "./workbench/paths.js";
import { migrateExplicitLegacyState } from "./workbench/device-state.js";
const VERSION = "0.3.0";
const OPTIONAL_INPUT_COMMANDS = new Set([
    "workbench.status",
    "workbench.doctor",
    "workbench.service-install",
    "workbench.service-uninstall",
]);
function parseArgs(argv) {
    if (argv.includes("--version") || argv.includes("-v"))
        return { versionOnly: true };
    const group = argv[0];
    const action = argv[1];
    if (!group || !action || group.startsWith("-") || action.startsWith("-")) {
        throw new VibeCliError("INVALID_INPUT", "Usage: vibe.mjs <project|task|workbench> <command> [--input <json-file>]");
    }
    const command = `${group}.${action}`;
    const inputIndex = argv.indexOf("--input");
    if (inputIndex < 0 || !argv[inputIndex + 1]) {
        if (OPTIONAL_INPUT_COMMANDS.has(command)) {
            return { versionOnly: false, command, inputPath: null };
        }
        throw new VibeCliError("INVALID_INPUT", "--input <json-file> is required");
    }
    return { versionOnly: false, command, inputPath: argv[inputIndex + 1] };
}
async function readInput(path) {
    if (!path)
        return {};
    try {
        const value = JSON.parse(await readFile(path, "utf8"));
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
export async function main(argv) {
    let command = "unknown";
    try {
        if (argv.includes("--help") || argv.includes("-h")) {
            process.stdout.write(`${workbenchHelp()}\n`);
            return 0;
        }
        const parsed = parseArgs(argv);
        if (parsed.versionOnly) {
            process.stdout.write(`${JSON.stringify({ ok: true, command: "version", version: VERSION })}\n`);
            return 0;
        }
        command = parsed.command;
        const input = await readInput(parsed.inputPath);
        if (!["workbench.disconnect", "workbench.service-install", "workbench.service-uninstall", "workbench.doctor"].includes(command) && typeof input.workspaceRoot === "string") {
            // Best-effort registration & recovery of the machine-wide vibe-syncd daemon.
            try {
                const root = await resolveProjectRoot(input.workspaceRoot, true);
                if (root) {
                    await migrateExplicitLegacyState(root);
                    const binding = await loadBinding(root);
                    if (binding) {
                        await registerWorkspace(root, binding);
                        await ensureSyncd();
                    }
                }
            }
            catch { /* lifecycle recovery is best effort and never blocks the command */ }
        }
        switch (command) {
            case "project.inspect": {
                const result = await inspectProject(String(input.workspaceRoot ?? ""));
                process.stdout.write(`${JSON.stringify(success(command, result))}\n`);
                return 0;
            }
            case "project.prepare-init": {
                const result = await prepareProjectInit(String(input.workspaceRoot ?? ""), String(input.template ?? "engineering-dev"));
                process.stdout.write(`${JSON.stringify(success(command, result))}\n`);
                return 0;
            }
            case "project.apply-init": {
                const result = await applyProjectInit({
                    workspaceRoot: String(input.workspaceRoot ?? ""),
                    previewToken: String(input.previewToken ?? ""),
                    userApproved: input.userApproved === true,
                    template: typeof input.template === "string" ? input.template : undefined,
                });
                process.stdout.write(`${JSON.stringify(success(command, result))}\n`);
                return 0;
            }
            case "task.start": {
                const result = await startTask(input);
                process.stdout.write(`${JSON.stringify(success(command, result))}\n`);
                return 0;
            }
            case "task.get": {
                const result = await getTask(input);
                process.stdout.write(`${JSON.stringify(success(command, result))}\n`);
                return 0;
            }
            case "task.transition": {
                const result = await transitionTaskCli(input);
                process.stdout.write(`${JSON.stringify(success(command, result))}\n`);
                return 0;
            }
            case "task.apply-review": {
                const result = await applyReview(input);
                process.stdout.write(`${JSON.stringify(success(command, result))}\n`);
                return 0;
            }
            case "workbench.connect":
            case "workbench.status":
            case "workbench.sync":
            case "workbench.conflicts":
            case "workbench.resolve":
            case "workbench.resolve-batch":
            case "workbench.disconnect":
            case "workbench.doctor":
            case "workbench.service-install":
            case "workbench.service-uninstall": {
                const result = await workbenchOperation(command.slice("workbench.".length), input);
                process.stdout.write(`${JSON.stringify(success(command, result))}\n`);
                return 0;
            }
            default:
                throw new VibeCliError("INVALID_INPUT", `Unsupported command: ${command}`);
        }
    }
    catch (error) {
        const cliError = error instanceof VibeCliError
            ? error
            : new VibeCliError("INTERNAL_ERROR", errorMessage(error), 5);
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
