#!/usr/bin/env node
import { stopSyncd } from "../dist/runtime/workbench/syncd.js";
import { uninstallSyncService } from "../dist/runtime/workbench/service.js";

if (!await stopSyncd()) throw new Error("Could not safely stop the sync daemon");
const result = await uninstallSyncService();
process.stdout.write(JSON.stringify(result) + "\n");
if (!result.ok) process.exitCode = 1;
