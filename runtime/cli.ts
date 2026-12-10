import { readFile } from "node:fs/promises";
import { VibeCliError, errorMessage } from "./errors.ts";
import { applyProjectInit, inspectProject, prepareProjectInit } from "./project.ts";
import { applyReview, getTask, startTask, transitionTaskCli } from "./task.ts";
import { workbenchHelp, workbenchOperation } from "./workbench/api.ts";
import { ensureWorker } from "./workbench/control.ts";
import { resolveProjectRoot } from "./workbench/paths.ts";
import { migrateExplicitLegacyState } from "./workbench/device-state.ts";

const VERSION = "0.2.6";

function parseArgs(argv: string[]) {
  if (argv.includes("--version") || argv.includes("-v")) return { versionOnly: true } as const;
  const group = argv[0];
  const action = argv[1];
  if (!group || !action || group.startsWith("-") || action.startsWith("-")) {
    throw new VibeCliError("INVALID_INPUT", "Usage: vibe.mjs <project|task|workbench> <command> --input <json-file>");
  }
  const inputIndex = argv.indexOf("--input");
  if (inputIndex < 0 || !argv[inputIndex + 1]) {
    throw new VibeCliError("INVALID_INPUT", "--input <json-file> is required");
  }
  return { versionOnly: false, command: `${group}.${action}`, inputPath: argv[inputIndex + 1] } as const;
}

async function readInput(path: string): Promise<Record<string, unknown>> {
  try {
    const value = JSON.parse(await readFile(path, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("input must be an object");
    return value as Record<string, unknown>;
  } catch (error) {
    throw new VibeCliError("INVALID_INPUT", `Unable to read input JSON: ${errorMessage(error)}`);
  }
}

function success(command: string, data: object = {}) {
  return { ok: true, command, ...data };
}

export async function main(argv: string[]): Promise<number> {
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
    if (command !== "workbench.disconnect" && typeof input.workspaceRoot === "string") {
      // Codex has no in-process plugin host. Every Vibe CLI invocation is the
      // equivalent lifecycle entry that keeps the plugin-owned worker alive.
      try {
        const root = await resolveProjectRoot(input.workspaceRoot, true);
        if (root) {
          await migrateExplicitLegacyState(root);
          await ensureWorker(root);
        }
      } catch { /* lifecycle recovery is best effort and never blocks the command */ }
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
        const result = await startTask(input as never);
        process.stdout.write(`${JSON.stringify(success(command, result))}\n`);
        return 0;
      }
      case "task.get": {
        const result = await getTask(input as never);
        process.stdout.write(`${JSON.stringify(success(command, result))}\n`);
        return 0;
      }
      case "task.transition": {
        const result = await transitionTaskCli(input as never);
        process.stdout.write(`${JSON.stringify(success(command, result))}\n`);
        return 0;
      }
      case "task.apply-review": {
        const result = await applyReview(input as never);
        process.stdout.write(`${JSON.stringify(success(command, result))}\n`);
        return 0;
      }
      case "workbench.connect":
      case "workbench.status":
      case "workbench.sync":
      case "workbench.conflicts":
      case "workbench.resolve":
      case "workbench.disconnect": {
        const result = await workbenchOperation(command.slice("workbench.".length), input);
        process.stdout.write(`${JSON.stringify(success(command, result))}\n`);
        return 0;
      }
      default:
        throw new VibeCliError("INVALID_INPUT", `Unsupported command: ${command}`);
    }
  } catch (error) {
    const cliError = error instanceof VibeCliError
      ? error
      : new VibeCliError("INTERNAL_ERROR", errorMessage(error), 5);
    const result = {
      ok: false,
      command,
      code: cliError.code,
      message: cliError.message,
      ...(cliError.details && typeof cliError.details === "object" ? cliError.details as Record<string, unknown> : {}),
    };
    process.stderr.write(`${cliError.code}: ${cliError.message}\n`);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return cliError.exitCode;
  }
}


