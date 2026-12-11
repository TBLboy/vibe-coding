#!/usr/bin/env node
import { installSyncService } from "../dist/runtime/workbench/service.js";

const result = await installSyncService();
process.stdout.write(JSON.stringify(result) + "\n");
if (!result.ok) process.exitCode = 1;
