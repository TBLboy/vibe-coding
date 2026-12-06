import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fingerprintArtifacts, evidenceCurrent } from "../../../core/artifact-evidence.ts";
import { createTask, ENGINEERING_RISKS, transitionTask, type EngineeringRisk, type NonFileCheck, type Task, type TaskEvent, type ReviewFinding, type VerificationScope } from "../../../core/task-machine.ts";
import { validateTaskRecord } from "../../../core/task-record.ts";
import { normalizeMode, modeStorageKey } from "../../../core/mode.ts";
import { activeTaskStorageKey, isTaskPointer } from "../../../core/review-authorization.ts";
import { BUILD_AGENT, isImplementationAgent } from "../../../core/roles.ts";

export interface ControlStorage { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void>; remove(key: string): Promise<void> }
export interface ControlHost {
  storage: ControlStorage;
  memoryRoot(sessionID: string): Promise<string | null>;
  workspace(sessionID: string): Promise<string | null>;
  childSession(sessionID: string): Promise<{ parentID?: string; agent?: string; outcome?: string }>;
  childContext(sessionID: string): Promise<readonly unknown[]>;
  /** Hash recorded by the sync manifest for a synced path, or null when the path is not tracked. Required for adopt. */
  syncedHash?(root: string, path: string): Promise<string | null>;
}
export interface Caller { sessionID: string; agent?: string }
export interface ReviewCall { messageID: string; id: string }
interface Receipt { owner: string; policy: Task["policy"]; digest: string; closed: boolean; review?: { digest: string; call?: ReviewCall; childSessionID?: string; observed?: boolean; failure?: string } }
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const MAIN_TRANSITIONS = ["begin_implementation", "begin_verification", "verification_passed", "verification_failed", "invalidate_verification", "record_decision", "block", "cancel"] as const;
const REVIEWER_TRANSITIONS = ["review_go", "review_changes_required"] as const;
/** A missing record is the first contact most Tasks have with the Runtime: name the
 * path, the frozen policy that must match, and a record that passes validation as-is. */
function startHint(taskID: string, path: string, policy: Task["policy"]): string {
  const template = {
    id: taskID, title: "<short title>", goal: "<objective, scope and constraints>", doneWhen: ["<observable acceptance criterion>"],
    policy, status: "active", phase: "prepare", decisions: [],
    verification: { status: "not_run", summary: "", checks: [], limitations: [] },
  };
  return [
    `No Task record at ${path}.`,
    "Create a fresh active/prepare record (UTF-8, no byte-order mark), then call start again:",
    JSON.stringify(template, null, 2),
  ].join("\n");
}
async function exists(path: string): Promise<boolean> {
  try { await realpath(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}
const locks = new Map<string, Promise<void>>();
async function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const pending = new Promise<void>(r => { release = r; });
  const tail = previous.then(() => pending);
  locks.set(key, tail);
  await previous;
  try { return await fn(); } finally { release(); if (locks.get(key) === tail) locks.delete(key); }
}
const object = (x: unknown): Record<string, unknown> => {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw new Error("Expected an object");
  return x as Record<string, unknown>;
};
const string = (x: unknown): string => { if (typeof x !== "string" || !x.trim()) throw new Error("Expected a nonempty string"); return x; };
const strings = (x: unknown): string[] => { if (!Array.isArray(x) || x.some(v => typeof v !== "string")) throw new Error("Expected a string array"); return x; };
const optionalString = (x: unknown) => x === undefined ? undefined : string(x);
const optionalStrings = (x: unknown) => x === undefined ? undefined : strings(x);
function parseScope(x: unknown): VerificationScope | undefined {
  if (x === undefined) return undefined;
  const s = object(x);
  if (s.kind !== "files" && s.kind !== "non_file" && s.kind !== "mixed") throw new Error("Invalid verification scope kind");
  const paths = (value: unknown, label: string): string[] | undefined => {
    if (value === undefined) return undefined;
    const list = strings(value);
    if (list.some(path => path.startsWith("/") || path.includes("\\") || path.split("/").some(part => !part || part === "." || part === ".." || part === ".git"))) throw new Error(`Invalid verification scope ${label}`);
    return list;
  };
  const exclusions = s.exclusions === undefined ? undefined : (Array.isArray(s.exclusions) ? s.exclusions.map(value => {
    const e = object(value);
    return { path: string(e.path), reason: string(e.reason) };
  }) : (() => { throw new Error("Invalid verification scope exclusions"); })());
  if (exclusions?.some(e => e.path.startsWith("/") || e.path.includes("\\") || e.path.split("/").some(part => !part || part === "." || part === ".." || part === ".git"))) throw new Error("Invalid verification scope exclusion path");
  return { kind: s.kind, targets: paths(s.targets, "targets"), dependencies: paths(s.dependencies, "dependencies"), exclusions } as VerificationScope;
}
function parseNonFileChecks(x: unknown, initial: boolean): NonFileCheck[] | undefined {
  if (x === undefined) return undefined;
  if (!Array.isArray(x)) throw new Error("nonFileChecks must be an array");
  return x.map(value => {
    const check = object(value);
    const status = initial ? "not_run" : string(check.status);
    if (!("not_run" === status || "passed" === status || "failed" === status || "blocked" === status || "not_applicable" === status)) throw new Error("Invalid non-file check status");
    return { name: string(check.name), target: string(check.target), revision: typeof check.revision === "string" ? check.revision : "", status: status as NonFileCheck["status"], result: initial ? "" : (typeof check.result === "string" ? check.result : ""), limitations: strings(check.limitations) };
  });
}
function parseFindings(x: unknown): ReviewFinding[] {
  if (!Array.isArray(x)) throw new Error("Expected findings array");
  return x.map(v => { const f = object(v); if (f.severity !== "critical" && f.severity !== "major" && f.severity !== "minor") throw new Error("Invalid finding severity"); return { severity: f.severity, requirement: string(f.requirement), location: string(f.location), problem: string(f.problem), requiredChange: string(f.requiredChange) }; });
}

function verdictEvent(text: string): TaskEvent | null {
  // The child is independently authorized and its final message is already
  // constrained by terminalReviewerText. Be tolerant of a short prose lead-in
  // or trailing note: LLMs occasionally wrap the otherwise valid JSON despite
  // the Agent contract. Never accept an arbitrary parent-authored substring.
  const trimmed = text.trim();
  let candidate = trimmed;
  const exactFence = trimmed.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i);
  // An exact JSON object wins over fence detection: finding text may itself quote a
  // fenced snippet, and that must not turn a well-formed verdict into a parse failure.
  const exactObject = trimmed.startsWith("{") && trimmed.endsWith("}");
  if (exactFence) candidate = exactFence[1].trim();
  else if (exactObject) candidate = trimmed;
  else if (trimmed.includes("```")) {
    const wrapped = trimmed.match(/^([^{}]{0,1024})```(?:json)?\s*\n([\s\S]*?)\n```([^{}]{0,1024})$/i);
    if (!wrapped || /```/u.test(wrapped[1]) || /```/u.test(wrapped[3])) throw new Error("Reviewer verdict wrapper is not bounded prose plus one JSON fence");
    candidate = wrapped[2].trim();
  } else {
    throw new Error("Reviewer final verdict must be exact JSON or one bounded JSON fence");
  }
  let record: Record<string, unknown>;
  try { record = object(JSON.parse(candidate)); }
  catch { throw new Error("Reviewer final verdict was not parseable JSON"); }
  const findings = parseFindings(record.findings);
  if (typeof record.requiresUserDecision !== "boolean") return null;
  if (record.verdict === "go" && findings.length === 0 && !record.requiresUserDecision) return { type: "review_go" };
  if ((record.verdict === "conditional" || record.verdict === "no-go") && findings.length) {
    return { type: "review_changes_required", verdict: record.verdict, findings, requiresUserDecision: record.requiresUserDecision };
  }
  return null;
}

/** Only the first un-compacted successful turn of a fresh child is usable.
 * Later prompts, compaction summaries, reasoning and intermediate text are not verdicts. */
function terminalReviewerText(messages: readonly unknown[]): string | null {
  const records = messages.map(object);
  if (records.filter(m => m.type === "user").length !== 1 || records.filter(m => m.type === "idle").length !== 1) return null;
  if (records.some(m => ["compaction", "agent-switched"].includes(String(m.type)))) return null;
  // OpenCode 2.4.x injects host-authored instruction attachments as `synthetic`
  // records (for example AGENTS.md context). They carry no agent, no idle marker
  // and no verdict text, so they cannot impersonate the reviewer's final turn.
  // Any other synthetic record still invalidates the transcript.
  const instructionAttachments = records.filter(m => m.type === "synthetic").every(m => {
    const instruction = object(object(m.metadata).instruction);
    const paths = instruction.paths;
    return Array.isArray(paths) && paths.length > 0 && paths.every(p => typeof p === "string" && p.trim());
  });
  if (!instructionAttachments) return null;
  const idle = records.at(-1), assistant = records.at(-2);
  if (idle?.type !== "idle" || idle.outcome !== "succeeded" || idle.error !== undefined) return null;
  if (assistant?.type !== "assistant" || assistant.agent !== "vibe-reviewer" || assistant.finish !== "stop" || assistant.error !== undefined) return null;
  const time = object(assistant.time);
  if (time.completed === undefined || time.completed === null || !Array.isArray(assistant.content)) return null;
  // Unsettled steps cannot be a completed review. A tool error that the reviewer
  // recovered from is not by itself a failed child execution.
  for (const message of records.filter(m => m.type === "assistant")) {
    if (message.agent !== "vibe-reviewer" || message.error !== undefined || object(message.time).completed === undefined) return null;
    if (!Array.isArray(message.content)) return null;
    for (const part of message.content.map(object)) {
      if (part.type === "tool" && !["completed", "error"].includes(String(object(part.state).status))) return null;
    }
  }
  const parts = assistant.content.map(object);
  if (parts.some(p => p.type === "tool")) return null;
  const text = parts.filter(p => p.type === "text").map(p => string(p.text)).join("");
  return text || null;
}

/** Runtime-owned lifecycle. The persisted Task remains the human-readable source;
 * plugin storage keeps only a project-scoped integrity/ownership receipt, not a second Task. */
export function createTaskController(host: ControlHost) {
  const storage = host.storage;
  async function location(sessionID: string, taskID: string, createDirectory = true) {
    if (!idPattern.test(taskID)) throw new Error("Invalid Task ID");
    const root = await host.memoryRoot(sessionID);
    if (!root) throw new Error("Project memory root unavailable");
    const key = `vibe-v2:task-receipt:${hash(root)}:${taskID}`;
    const base = resolve(root, ".vibe");
    if (await realpath(base) !== base) throw new Error("Unsafe .vibe root");
    const dir = resolve(base, "tasks");
    if (createDirectory) await mkdir(dir, { recursive: true });
    if (await realpath(dir) !== dir) throw new Error("Unsafe Task directory");
    return { root, key, path: resolve(dir, `${taskID}.json`) };
  }
  type Location = Awaited<ReturnType<typeof location>>;
  async function load(loc: Location, taskID: string) {
    if (!await exists(loc.path)) throw new Error(`Task record not found: ${loc.path}`);
    if (await realpath(loc.path) !== loc.path) throw new Error("Unsafe Task file");
    const raw = await readFile(loc.path, "utf8");
    // A byte-order mark carries no JSON meaning; ignoring it keeps editors and
    // PowerShell writers from turning a valid record into an opaque parse error.
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    let value: Task;
    try { value = JSON.parse(text) as Task; }
    catch (error) { throw new Error(`Task record is not valid JSON: ${loc.path} (${error instanceof Error ? error.message : String(error)}). Save it as UTF-8 without a byte-order mark, then retry`); }
    const problems = validateTaskRecord(value, taskID);
    if (problems.length) throw new Error(problems.join("; "));
    return { task: value, digest: hash(text) };
  }
  async function save(loc: Location, task: Task, receipt: Receipt) {
    const problems = validateTaskRecord(task, task.id);
    if (problems.length) throw new Error(problems.join("; "));
    const raw = JSON.stringify(task, null, 2) + "\n";
    const tmp = `${loc.path}.${randomUUID()}.tmp`;
    try { await writeFile(tmp, raw, { flag: "wx", mode: 0o600 }); await rename(tmp, loc.path); }
    finally { await unlink(tmp).catch(() => {}); }
    // If the storage write fails after rename, next call rejects the mismatched receipt.
    await storage.set(loc.key, { ...receipt, digest: hash(raw) });
  }
  async function registered(loc: Location, taskID: string) {
    const receipt = await storage.get(loc.key) as Receipt | undefined;
    if (!receipt) throw new Error("Unregistered/legacy Task: preserve the original, start a new Task ID and re-verify; no automatic trust import");
    const { task, digest } = await load(loc, taskID);
    if (receipt.digest !== digest || receipt.policy !== task.policy) throw new Error("Task was changed outside Runtime; restore the last registered record or start a new Task");
    return { task, receipt };
  }
  async function markReviewFailure(loc: Location, receipt: Receipt, reason: string): Promise<void> {
    if (!receipt.review) return;
    await storage.set(loc.key, { ...receipt, review: { ...receipt.review, failure: reason } });
  }
  async function current(task: Task, sessionID: string) {
    const evidence = task.verification.evidence;
    const workspace = await host.workspace(sessionID);
    return Boolean(evidence && workspace && evidence.root === workspace && await evidenceCurrent(evidence));
  }
  async function pointer(sessionID: string, task: Task, active: boolean) {
    await storage.set(activeTaskStorageKey(sessionID), { taskID: task.id, policy: task.policy, active });
  }
  async function ensureNoOther(sessionID: string, taskID: string) {
    const p = await storage.get(activeTaskStorageKey(sessionID));
    if (isTaskPointer(p) && p.active && p.taskID !== taskID) throw new Error(`Task ${p.taskID} is already active`);
  }
  async function control(input: Record<string, unknown>, caller: Caller): Promise<string> {
    if (!isImplementationAgent(caller.agent)) throw new Error(`Only ${BUILD_AGENT} can control Tasks`);
    const taskID = string(input.taskID), action = string(input.action);
    const loc = await location(caller.sessionID, taskID);
    return serial(loc.root, async () => {
      const sessionID = caller.sessionID;
      await ensureNoOther(sessionID, taskID);
      if (action === "start") {
        if (await storage.get(loc.key)) throw new Error("Task ID is already registered; use resume");
        const mode = normalizeMode(await storage.get(modeStorageKey(sessionID)));
        if (!await exists(loc.path)) throw new Error(startHint(taskID, loc.path, mode));
        const { task } = await load(loc, taskID);
        const fresh = createTask({ id: task.id, title: task.title, goal: task.goal, doneWhen: task.doneWhen, policy: mode });
        if (task.policy !== mode || task.status !== "active" || task.phase !== "prepare" || task.verification.status !== "not_run" || task.review || task.decisions.length) throw new Error("New Task must be a fresh prepare record matching Session mode");
        await save(loc, fresh, { owner: sessionID, policy: mode, digest: "", closed: false });
        await pointer(sessionID, fresh, true);
        return `Task ${taskID} started in prepare.`;
      }
      if (action === "adopt") {
        // Cross-device continuation: a Task file delivered by sync is the authoritative record. Take it over only when it is intact
        // (matches the sync manifest hash, passes schema) and not terminal; old evidence and review permits are void.
        if (!host.syncedHash) throw new Error("Task adoption is unavailable: sync manifest is not connected");
        const prior = await storage.get(loc.key) as Receipt | undefined;
        if (prior?.closed) throw new Error("Task is closed; start a new Task");
        const { task: synced, digest } = await load(loc, taskID);
        if (await host.syncedHash(loc.root, `.vibe/tasks/${taskID}.json`) !== digest) throw new Error("Task file does not match the synced version; sync first or start a new Task");
        if (synced.status === "completed" || synced.status === "cancelled") throw new Error("Terminal Tasks cannot be adopted");
        const adopted: Task = {
          ...synced,
          phase: synced.phase === "prepare" ? "prepare" : "implement",
          verification: { status: "not_run", summary: "", checks: [], limitations: [] },
          review: synced.review ? { ...synced.review, verdict: "pending", findings: [] } : undefined,
          nextAction: synced.nextAction ?? "Adopted from another device: re-run implementation checks and verify again.",
        };
        if (prior && prior.owner !== sessionID) { const old = await storage.get(activeTaskStorageKey(prior.owner)); if (isTaskPointer(old, taskID)) await pointer(prior.owner, adopted, false); }
        await save(loc, adopted, { owner: sessionID, policy: adopted.policy, digest: "", closed: false });
        await pointer(sessionID, adopted, true);
        return `Task ${taskID} adopted with frozen policy ${adopted.policy}; verification and review must be redone.`;
      }
      let { task, receipt } = await registered(loc, taskID);
      if (receipt.closed) throw new Error("Task is closed; start a new Task");
      if (action === "resume") {
        if (task.status === "blocked") throw new Error("Use resume_blocked with a recorded decision when required");
        if (task.status !== "active" && task.status !== "completed" && task.status !== "cancelled") throw new Error("Task cannot resume");
        // Reclaim after interruption, preserving frozen policy. Any old owner loses authority.
        if (receipt.owner !== sessionID) { const old = await storage.get(activeTaskStorageKey(receipt.owner)); if (isTaskPointer(old, taskID)) await pointer(receipt.owner, task, false); }
        receipt = { ...receipt, owner: sessionID, review: undefined };
        await storage.set(loc.key, JSON.parse(JSON.stringify(receipt)));
        await pointer(sessionID, task, true);
        return `Task ${taskID} resumed with frozen policy ${task.policy}.`;
      }
      if (action === "resume_blocked") {
        if (task.status !== "blocked") throw new Error("Only blocked Tasks can resume_blocked");
        const e = object(input.event ?? {});
        const phase = e.phase;
        if (phase !== undefined && !["prepare", "implement", "verify", "review"].includes(String(phase))) throw new Error("Invalid resume phase");
        if (task.phase === "review" && task.review?.verdict !== "pending" && phase !== "implement") throw new Error("Resolve reviewer findings by resuming into implementation with a recorded decision");
        task = transitionTask(task, { type: "resume", phase: phase as Task["phase"] | undefined, decision: optionalString(e.decision), nextAction: optionalString(e.nextAction) });
        if (receipt.owner !== sessionID) { const old = await storage.get(activeTaskStorageKey(receipt.owner)); if (isTaskPointer(old, taskID)) await pointer(receipt.owner, task, false); }
        receipt = { owner: sessionID, policy: task.policy, digest: "", closed: false };
        await save(loc, task, receipt); await pointer(sessionID, task, true);
        return `Task ${taskID} resumed from blocker.`;
      }
      const p = await storage.get(activeTaskStorageKey(sessionID));
      if (receipt.owner !== sessionID || !isTaskPointer(p, taskID) || !p.active) throw new Error("Task is not active in this Session; resume first");
      if (action === "pause") {
        if (task.status !== "blocked") throw new Error("Only blocked Tasks may pause");
        delete receipt.review; await storage.set(loc.key, receipt); await pointer(sessionID, task, false);
        return `Task ${taskID} paused.`;
      }
      if (action === "close") {
        if (task.status !== "cancelled" && (task.status !== "completed" || !await current(task, sessionID) || (task.policy === "strict" && task.review?.verdict !== "go"))) throw new Error("Completion requires current verification and, for strict, a reviewer go; invalidate stale evidence and re-verify");
        await storage.set(loc.key, { owner: sessionID, policy: task.policy, digest: receipt.digest, closed: true });
        await pointer(sessionID, task, false);
        return `Task ${taskID} closed.`;
      }
      if (action === "authorize_review") {
        if (task.policy !== "strict" || task.phase !== "review" || task.status !== "active" || task.review?.verdict !== "pending" || !await current(task, sessionID)) throw new Error("Review requires active strict Task with current verification and pending verdict");
        if (receipt.review) throw new Error("Review already authorized; use reset_review if the call failed or was interrupted");
        await storage.set(loc.key, { ...receipt, review: { digest: receipt.digest } });
        return `Reviewer permit issued for ${taskID}. Invoke a fresh native vibe-reviewer with the current Task and diff; omit sessionID. A running result is only a launch: wait for the host notification without polling. Runtime reads the child's terminal verdict at the next natural parent continuation. Never submit or copy a verdict yourself.`;
      }
      if (action === "reset_review") {
        if (task.phase !== "review" || task.review?.verdict !== "pending") throw new Error("No pending review");
        delete receipt.review; await storage.set(loc.key, receipt); return "Pending review invalidated; authorize a new round.";
      }
      if (action !== "transition") throw new Error("Unknown Task action");
      const e = object(input.event);
      let event: TaskEvent;
      switch (e.type) {
        case "begin_implementation": {
          // Risk is recorded, never gated: mode alone decides whether the reviewer runs.
          const risk = string(e.risk);
          if (!(ENGINEERING_RISKS as readonly string[]).includes(risk)) throw new Error("Invalid engineering risk");
          event = { type: e.type, risk: risk as EngineeringRisk }; break;
        }
        case "begin_verification": {
          const workspace = await host.workspace(sessionID);
          if (!workspace) throw new Error("Workspace unavailable");
          const memoryRoot = await host.memoryRoot(sessionID);
          if (!memoryRoot) throw new Error("Project memory root unavailable");
          const scope = parseScope(e.scope);
          const artifacts = e.artifacts === undefined ? [] : strings(e.artifacts);
          const nonFileChecks = parseNonFileChecks(e.nonFileChecks, true) ?? [];
          const kind = scope?.kind ?? "files";
          if (kind === "files" && !artifacts.length) throw new Error("File verification requires explicit artifacts");
          if (kind === "mixed" && (!artifacts.length || !nonFileChecks.length)) throw new Error("Mixed verification requires explicit artifacts and at least one non-file check");
          if (kind === "non_file" && (artifacts.length || !nonFileChecks.length)) throw new Error("Non-file verification requires at least one non-file check and no file artifacts");
          event = { type: e.type, evidence: await fingerprintArtifacts(workspace, artifacts, scope, memoryRoot), nonFileChecks: nonFileChecks.length ? nonFileChecks : undefined }; break;
        }
        case "verification_passed": {
          // Never-begun and stale evidence fail the same freshness check; only the
          // stale case means the checks themselves must be re-run.
          if (task.phase !== "verify" || !task.verification.evidence) throw new Error(`Verification has not begun (phase: ${task.phase}); call begin_verification with the covered artifacts before recording a result`);
          if (!await current(task, sessionID)) throw new Error("Artifact evidence changed or missing; invalidate verification and re-run checks");
          if (e.status !== undefined && e.status !== "passed" && e.status !== "not_applicable") throw new Error("Invalid verification status");
          event = { type: e.type, status: e.status, summary: string(e.summary), checks: optionalStrings(e.checks), limitations: optionalStrings(e.limitations), nonFileChecks: parseNonFileChecks(e.nonFileChecks, false), notApplicableReason: optionalString(e.notApplicableReason) }; break;
        }
        case "verification_failed": event = { type: e.type, summary: string(e.summary), checks: optionalStrings(e.checks), limitations: optionalStrings(e.limitations) }; break;
        case "invalidate_verification": event = { type: e.type }; break;
        case "record_decision": event = { type: e.type, decision: string(e.decision) }; break;
        case "block": case "cancel": event = { type: e.type, reason: string(e.reason) }; break;
        default: {
          const type = String(e.type);
          throw new Error((REVIEWER_TRANSITIONS as readonly string[]).includes(type)
            ? `Transition "${type}" is reviewer-only; Runtime records it from the bound reviewer child, never from ${BUILD_AGENT}`
            : `Unsupported transition type: ${typeof e.type === "string" ? `"${type}"` : "(missing)"}. Use one of: ${MAIN_TRANSITIONS.join(", ")}`);
        }
      }
      task = transitionTask(task, event);
      await save(loc, task, { owner: sessionID, policy: task.policy, digest: "", closed: false });
      return `Task ${taskID}: ${task.status}/${task.phase}.`;
    });
  }
  async function admit(sessionID: string, agent: string | undefined, call: ReviewCall | undefined): Promise<boolean> {
    if (!isImplementationAgent(agent) || !call?.messageID || !call.id) return false;
    const p = await storage.get(activeTaskStorageKey(sessionID));
    if (!isTaskPointer(p) || !p.active || p.policy !== "strict") return false;
    const loc = await location(sessionID, p.taskID);
    return serial(loc.root, async () => {
      const { task, receipt } = await registered(loc, p.taskID);
      if (receipt.owner !== sessionID || receipt.closed || !receipt.review || receipt.review.call || receipt.review.digest !== receipt.digest || task.phase !== "review" || task.status !== "active" || !await current(task, sessionID)) return false;
      await storage.set(loc.key, { ...receipt, review: { ...receipt.review, call } });
      return true;
    });
  }
  /** Observe a native launch/completion. Admission and status running are not verdicts.
    * The main Agent cannot submit a verdict through a custom tool. */
  async function complete(parent: string, agent: string, call: ReviewCall, input: unknown, output: unknown): Promise<boolean> {
    if (!isImplementationAgent(agent)) return false;
    const p = await storage.get(activeTaskStorageKey(parent));
    if (!isTaskPointer(p) || !p.active || p.policy !== "strict") return false;
    const loc = await location(parent, p.taskID);
    return serial(loc.root, async () => {
      const { task, receipt } = await registered(loc, p.taskID);
      const expected = receipt.review?.call;
      const reject = async (reason: string) => { await markReviewFailure(loc, receipt, reason); return false; };
      if (receipt.owner !== parent || receipt.closed || !expected || expected.id !== call.id || expected.messageID !== call.messageID || receipt.review?.digest !== receipt.digest || task.phase !== "review" || task.status !== "active") return reject("Reviewer completion did not match the authorized strict Task/call.");
      // The host delivered a completion event for this permit. Record that before
      // any later rejection so reconcile cannot reattribute the cause to an unbound launch.
      receipt.review!.observed = true;
      await storage.set(loc.key, { ...receipt, review: { ...receipt.review } });
      if (!await current(task, parent)) return reject("Reviewer completion arrived after verification evidence became stale.");
      let request: Record<string, unknown>, result: Record<string, unknown>;
      try { request = object(input); result = object(output); } catch { return reject("Reviewer completion payload was not an object."); }
      if (request.agent !== "vibe-reviewer" || request.sessionID !== undefined || typeof result.sessionID !== "string" || !result.sessionID) return reject("Reviewer completion payload had no valid child Session identity.");
      // A duplicate launch cannot replace the bound child or inject a completed result.
      if (receipt.review?.childSessionID) return reject("A second Reviewer child attempted to replace the already-bound child.");
      const child = await host.childSession(result.sessionID);
      if (child.parentID !== parent || child.agent !== "vibe-reviewer" || await host.workspace(result.sessionID) !== await host.workspace(parent)) return reject("Reviewer child identity or workspace did not match the parent.");
      if (result.status === "running") {
        if (!await current(task, parent)) return reject("Reviewer launch arrived after verification evidence became stale.");
        await storage.set(loc.key, { ...receipt, review: { ...receipt.review!, childSessionID: result.sessionID } });
        return false;
      }
      // Preserve the older synchronous native contract; a background launch must
      // use the separate host-owned child transcript path below.
      if (request.background === true || result.status !== "completed" || typeof result.output !== "string") return reject("Reviewer native completion was neither a valid synchronous result nor a bindable background launch.");
      if (child.outcome !== "succeeded") return reject("Reviewer child ended without a successful terminal outcome; reset_review and retry.");
      let event: TaskEvent | null;
      try { event = verdictEvent(result.output); } catch { return reject("Reviewer final verdict was malformed or not machine-readable JSON."); }
      if (!event) return reject("Reviewer final verdict did not satisfy the structured verdict contract.");
      if (!await current(task, parent)) return reject("Reviewer verdict arrived after verification evidence became stale.");
      const next = transitionTask(task, event);
      await save(loc, next, { owner: parent, policy: task.policy, digest: "", closed: false });
      return true;
    });
  }

  /** Called only on a natural parent context continuation (including the host's
   * background completion notice), not by an Agent completion tool or timer. */
  async function reconcile(parent: string): Promise<boolean> {
    const p = await storage.get(activeTaskStorageKey(parent));
    if (!isTaskPointer(p) || !p.active || p.policy !== "strict") return false;
    const loc = await location(parent, p.taskID);
    return serial(loc.root, async () => {
      const { task, receipt } = await registered(loc, p.taskID);
      const review = receipt.review;
      if (receipt.owner !== parent || receipt.closed || !review?.call || review.digest !== receipt.digest || task.phase !== "review" || task.status !== "active") {
        return false;
      }
      if (!review.childSessionID) {
        // Any completion event recorded for this permit owns the diagnosis,
        // including a call-identity mismatch or an observed-but-rejected launch.
        // Only a permit with no completion at all is an unbound launch.
        if (!review.observed && !review.failure) await markReviewFailure(loc, receipt, "Reviewer child was not bound by the host execute.after event; reset_review and authorize a fresh review.");
        return false;
      }
      if (!await current(task, parent)) {
        await markReviewFailure(loc, receipt, "Reviewer child completed after verification evidence became stale; re-verify before retrying.");
        return false;
      }
      const child = await host.childSession(review.childSessionID);
      if (child.parentID !== parent || child.agent !== "vibe-reviewer" || await host.workspace(review.childSessionID) !== await host.workspace(parent)) {
        await markReviewFailure(loc, receipt, "Reviewer child identity, outcome or workspace did not match the bound parent.");
        return false;
      }
      // A native background child has no terminal outcome until the host posts
      // its completion. Keep the review pending without a failure diagnostic.
      if (child.outcome === undefined || child.outcome === "running") return false;
      if (child.outcome !== "succeeded") {
        await markReviewFailure(loc, receipt, "Reviewer child ended without a successful terminal outcome; reset_review and retry.");
        return false;
      }
      const text = terminalReviewerText(await host.childContext(review.childSessionID));
      if (text === null) {
        await markReviewFailure(loc, receipt, "Reviewer child transcript was not a fresh successful terminal turn; reset_review and retry.");
        return false;
      }
      let event: TaskEvent | null;
      try { event = verdictEvent(text); } catch {
        await markReviewFailure(loc, receipt, "Reviewer final verdict was not parseable structured JSON; reset_review and retry.");
        return false;
      }
      const settledChild = await host.childSession(review.childSessionID);
      if (!event || settledChild.parentID !== parent || settledChild.agent !== "vibe-reviewer" || settledChild.outcome !== "succeeded" || await host.workspace(review.childSessionID) !== await host.workspace(parent) || !await current(task, parent)) {
        await markReviewFailure(loc, receipt, "Reviewer result became stale or failed identity/evidence rechecks; reset_review and retry.");
        return false;
      }
      const next = transitionTask(task, event);
      await save(loc, next, { owner: parent, policy: task.policy, digest: "", closed: false });
      return true;
    });
  }
  async function reviewFailure(parent: string): Promise<string | undefined> {
    const p = await storage.get(activeTaskStorageKey(parent));
    if (!isTaskPointer(p) || !p.active || p.policy !== "strict") return undefined;
    const loc = await location(parent, p.taskID, false);
    const { receipt } = await registered(loc, p.taskID);
    return receipt.review?.failure;
  }
  /** Read-only access to the existing review context. No new permit or receipt.
   * Before background binding, a host-created fresh child may already be running.
   * Once bound, only that child can investigate; completed children cannot reuse it. */
  async function reviewWorkspace(caller: Caller): Promise<{ root: string; memoryRoot: string; artifacts: string[]; dependencies: string[]; scope?: VerificationScope; authorization: string } | null> {
    if (caller.agent !== "vibe-reviewer") return null;
    const child = await host.childSession(caller.sessionID);
    if (child.agent !== "vibe-reviewer" || !child.parentID || child.outcome != null) return null;
    const parent = child.parentID;
    const p = await storage.get(activeTaskStorageKey(parent));
    if (!isTaskPointer(p) || !p.active || p.policy !== "strict") return null;
    const loc = await location(parent, p.taskID, false);
    const { task, receipt } = await registered(loc, p.taskID);
    const review = receipt.review;
    if (receipt.owner !== parent || receipt.closed || task.policy !== "strict" || task.phase !== "review" || task.status !== "active" || task.review?.verdict !== "pending" || !review?.call || review.digest !== receipt.digest || (review.childSessionID && review.childSessionID !== caller.sessionID)) return null;
    const workspace = await host.workspace(parent);
    const memoryRoot = await host.memoryRoot(parent);
    const evidence = task.verification.evidence;
    const dependencies = evidence?.scope?.dependencies ?? [];
    return workspace && memoryRoot && workspace === await host.workspace(caller.sessionID) && evidence?.root === workspace ? { root: workspace, memoryRoot, artifacts: evidence.paths, dependencies, scope: evidence.scope, authorization: hash(JSON.stringify([receipt.owner, receipt.digest, review.call, evidence.scope, memoryRoot])) } : null;
  }
  return { control, admit, complete, reconcile, reviewFailure, reviewWorkspace };
}
