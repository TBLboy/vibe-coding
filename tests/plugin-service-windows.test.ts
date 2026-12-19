import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inspectSyncService, renderWindowsLauncher, renderWindowsTaskXml, stableSyncdLauncherPath, stableSyncdScriptPath, WINDOWS_TASK_NAME, windowsWscriptPath, type ExecRunner } from "../runtime/workbench/service.ts";
import { launcherParentPid } from "../runtime/workbench/syncd.ts";

// Column order is stable across UI languages; the headers and the status text are not.
const HEADER_EN = '"HostName","TaskName","Next Run Time","Status","Logon Mode","Last Run Time","Last Result","Author","Task To Run","Start Date"';
const HEADER_ZH = '"主机名","任务名","下次运行时间","模式","登录状态","上次运行时间","上次结果","创建者","要运行的任务","起始于"';

function queryOutput(options: { header?: string; status: string; lastResult: string; command: string }): string {
  const cells = ["PC", `\\${WINDOWS_TASK_NAME}`, "N/A", options.status, "Interactive only", "N/A", options.lastResult, "user", options.command, "N/A"];
  const row = cells.map(cell => `"${cell.replaceAll('"', '""')}"`).join(",");
  return [options.header ?? HEADER_EN, row].join("\r\n");
}

async function withEnv(work: (env: NodeJS.ProcessEnv, stateRoot: string) => Promise<void>): Promise<void> {
  const stateRoot = await mkdtemp(join(tmpdir(), "vibe-service-windows-"));
  try {
    await work({ ...process.env, VIBE_STATE_HOME: stateRoot }, stateRoot);
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
  }
}

function inspectWith(exec: ExecRunner, env: NodeJS.ProcessEnv) {
  return inspectSyncService({ env, platform: "win32", exec });
}

test("a Chinese UI writes the status text and drops the quotes; both are read without them", async () => {
  await withEnv(async (env) => {
    const stable = stableSyncdScriptPath(env);
    const nodePath = process.execPath;
    const command = `${nodePath} ${stable} --state-root "${env.VIBE_STATE_HOME}"`;
    const status = await inspectWith(
      () => queryOutput({ header: HEADER_ZH, status: "正在运行", lastResult: "267009", command }),
      env,
    );
    assert.equal(status.installed, true);
    assert.equal(status.loaded, true, "SCHED_S_TASK_RUNNING is the running state, not the localized label");
    assert.equal(status.configuredNodePath, nodePath, "the node path contains spaces and no quotes remain");
    assert.equal(status.configuredScriptPath, stable);
    assert.equal(status.nodePathExists, true);
    assert.equal(status.matchesCurrentBuild, true);
    assert.equal(status.detail, "registered_and_running");
  });
});

test("a finished task is idle even though its result is not the running code", async () => {
  await withEnv(async (env) => {
    const stable = stableSyncdScriptPath(env);
    const command = `${process.execPath} ${stable} --state-root "${env.VIBE_STATE_HOME}"`;
    const status = await inspectWith(
      () => queryOutput({ header: HEADER_ZH, status: "就绪", lastResult: "-1073741510", command }),
      env,
    );
    assert.equal(status.loaded, false);
    assert.equal(status.matchesCurrentBuild, true);
    assert.equal(status.detail, "registered_idle");
  });
});

test("the quoted English form of the same task is still read", async () => {
  await withEnv(async (env) => {
    const stable = stableSyncdScriptPath(env);
    const command = `"${process.execPath}" "${stable}" --state-root "${env.VIBE_STATE_HOME}"`;
    const status = await inspectWith(
      () => queryOutput({ status: "Running", lastResult: "267009", command }),
      env,
    );
    assert.equal(status.loaded, true);
    assert.equal(status.configuredNodePath, process.execPath);
    assert.equal(status.configuredScriptPath, stable);
    assert.equal(status.matchesCurrentBuild, true);
  });
});

test("a task of another version is reported, not silently accepted", async () => {
  await withEnv(async (env) => {
    const older = stableSyncdScriptPath(env).replace(/[\\/]runtime[\\/][^\\/]+[\\/]/u, "/runtime/0.0.1/");
    const command = `${process.execPath} ${older} --state-root "${env.VIBE_STATE_HOME}"`;
    const status = await inspectWith(
      () => queryOutput({ header: HEADER_ZH, status: "正在运行", lastResult: "267009", command }),
      env,
    );
    assert.equal(status.loaded, true);
    assert.equal(status.configuredScriptPath, older);
    assert.equal(status.matchesCurrentBuild, false, "a different runtime version is not the current build");
  });
});

async function writeLauncher(env: NodeJS.ProcessEnv, nodePath: string): Promise<string> {
  const launcher = stableSyncdLauncherPath(env);
  await mkdir(dirname(launcher), { recursive: true });
  const text = renderWindowsLauncher({ nodePath, scriptPath: stableSyncdScriptPath(env), stateRoot: env.VIBE_STATE_HOME! });
  await writeFile(launcher, Buffer.from(`\uFEFF${text}`, "utf16le"));
  return launcher;
}

test("the hidden launcher entry is recognized and its interpreter is read back", async () => {
  await withEnv(async (env) => {
    const launcher = await writeLauncher(env, process.execPath);
    for (const command of [
      `"${windowsWscriptPath(env)}" //B //NoLogo "${launcher}"`,
      `${windowsWscriptPath(env)} //B //NoLogo ${launcher}`,
    ]) {
      const status = await inspectWith(
        () => queryOutput({ header: HEADER_ZH, status: "正在运行", lastResult: "267009", command }),
        env,
      );
      assert.equal(status.launcherPath, launcher, "schtasks may return the command with or without quotes");
      assert.equal(status.configuredScriptPath, launcher);
      assert.equal(status.configuredNodePath, process.execPath);
      assert.equal(status.matchesCurrentBuild, true);
      assert.equal(status.loaded, true);
    }
  });
});

test("the task definition keeps sync running on battery, past the default limit, and restarts after any stop", () => {
  const launcher = "C:\\Users\\u\\vibe-worklog\\runtime\\0.1.4\\vibe-syncd.vbs";
  const xml = renderWindowsTaskXml({ launcherPath: launcher, userId: "PC\\user", startBoundary: "2026-12-19T22:58:00" });
  assert.match(xml, /<DisallowStartIfOnBatteries>false<\/DisallowStartIfOnBatteries>/u);
  assert.match(xml, /<StopIfGoingOnBatteries>false<\/StopIfGoingOnBatteries>/u);
  assert.match(xml, /<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/u, "no 72-hour default limit");
  assert.match(xml, /<RestartOnFailure>\s*<Count>3<\/Count>\s*<Interval>PT1M<\/Interval>\s*<\/RestartOnFailure>/u);
  assert.match(xml, /<TimeTrigger>\s*<StartBoundary>2026-12-19T22:58:00<\/StartBoundary>\s*<Repetition>\s*<Interval>PT5M<\/Interval>\s*<StopAtDurationEnd>false<\/StopAtDurationEnd>\s*<\/Repetition>\s*<\/TimeTrigger>/u, "a repeating time trigger is the five-minute watchdog; repetition on the logon trigger alone schedules no next run");
  assert.match(xml, /<LogonTrigger \/>/u, "logon still starts the daemon immediately");
  assert.match(xml, /<MultipleInstancesPolicy>IgnoreNew<\/MultipleInstancesPolicy>/u, "a repeat never doubles the daemon");
  assert.match(xml, /<Command>"[^"]*wscript\.exe"<\/Command>/u);
  assert.ok(xml.includes(`<Arguments>//B //NoLogo "${launcher}"</Arguments>`), "the task runs the hidden launcher");
});

test("only a launcher-started child watches its parent, so a direct run is left alone", () => {
  assert.equal(launcherParentPid({ VIBE_SYNCD_LAUNCHER: "1" }, 4242, "win32"), 4242);
  assert.equal(launcherParentPid({}, 4242, "win32"), null);
  assert.equal(launcherParentPid({ VIBE_SYNCD_LAUNCHER: "0" }, 4242, "win32"), null);
  assert.equal(launcherParentPid({ VIBE_SYNCD_LAUNCHER: "1" }, 4242, "darwin"), null);
  assert.equal(launcherParentPid({ VIBE_SYNCD_LAUNCHER: "1" }, 0, "win32"), null);
});
