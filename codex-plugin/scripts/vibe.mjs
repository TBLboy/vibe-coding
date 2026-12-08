#!/usr/bin/env node
import { main } from "../runtime/codex/cli.ts";

process.exitCode = await main(process.argv.slice(2));
