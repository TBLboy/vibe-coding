import { MODES } from "./policy.js";
import { ENGINEERING_RISKS } from "./task-machine.js";
const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const STATUSES = ["active", "blocked", "completed", "cancelled"];
const PHASES = ["prepare", "implement", "verify", "review", "complete"];
const VERIFICATION_STATUSES = ["not_run", "passed", "failed", "not_applicable", "blocked"];
const REVIEW_VERDICTS = ["pending", "go", "conditional", "no-go"];
const FINDING_SEVERITIES = ["critical", "major", "minor"];
const SCOPE_KINDS = ["files", "non_file", "mixed"];
const NON_FILE_STATUSES = ["not_run", "passed", "failed", "blocked", "not_applicable"];
function isStringArray(value) {
    return Array.isArray(value) && value.every((item) => typeof item === "string");
}
function onlyKeys(value, allowed, label, problems) {
    for (const key of Object.keys(value))
        if (value[key] !== undefined && !allowed.includes(key))
            problems.push(`${label}.${key} is not allowed by the Task Schema`);
}
function nonemptyStrings(value) {
    return isStringArray(value) && value.every(item => item.length > 0);
}
function oneOf(list, value) {
    return typeof value === "string" && list.includes(value);
}
function isSafeRelativePath(value) {
    return typeof value === "string" && value.length > 0 && !value.startsWith("/") && !/^[A-Za-z]:/.test(value) && !/[\u0000-\u001f]/u.test(value) && !value.includes("\\") && !value.split("/").some(segment => !segment || segment === "." || segment === ".." || segment === ".git");
}
function validateNonFileChecks(value, label, problems) {
    if (!Array.isArray(value)) {
        problems.push(`${label} must be an array`);
        return false;
    }
    for (const check of value) {
        if (!check || typeof check !== "object" || Array.isArray(check)) {
            problems.push(`${label} entries must be objects`);
            continue;
        }
        const item = check;
        onlyKeys(item, ["name", "target", "revision", "status", "result", "limitations"], label, problems);
        if (typeof item.name !== "string" || !item.name.length || typeof item.target !== "string" || !item.target.length)
            problems.push(`${label} entries require nonempty name and target`);
        if (["name", "target", "revision", "result"].some(key => typeof item[key] !== "string"))
            problems.push(`${label} entries require name, target, revision and result strings`);
        if (!oneOf(NON_FILE_STATUSES, item.status))
            problems.push(`${label} entry status is invalid`);
        if (!isStringArray(item.limitations))
            problems.push(`${label} entries require limitations string arrays`);
        if (item.status === "not_applicable" && typeof item.result === "string" && !item.result.trim())
            problems.push(`${label} not_applicable entries require a reason in result`);
    }
    return problems.length === 0;
}
function validateScope(value, problems) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        problems.push("verification.scope must be an object");
        return false;
    }
    const scope = value;
    onlyKeys(scope, ["kind", "targets", "dependencies", "exclusions"], "verification.evidence.scope", problems);
    if (!oneOf(SCOPE_KINDS, scope.kind))
        problems.push("verification.scope.kind is invalid");
    for (const key of ["targets", "dependencies"]) {
        if (scope[key] !== undefined && (!isStringArray(scope[key]) || scope[key].some(path => !isSafeRelativePath(path))))
            problems.push(`verification.scope.${key} must contain safe relative paths`);
    }
    if (scope.exclusions !== undefined) {
        if (!Array.isArray(scope.exclusions))
            problems.push("verification.scope.exclusions must be an array");
        else
            for (const exclusion of scope.exclusions) {
                const item = exclusion;
                if (item && typeof item === "object" && !Array.isArray(item))
                    onlyKeys(item, ["path", "reason"], "exclusion", problems);
                if (!item || typeof item !== "object" || Array.isArray(item) || !isSafeRelativePath(item.path) || typeof item.reason !== "string" || !item.reason.trim())
                    problems.push("verification.scope exclusions require safe path and reason");
            }
    }
    return problems.length === 0;
}
/**
 * Structural validation of a persisted Task record against `schemas/task.schema.json`
 * and the invariants of `task-machine.ts`. Returns a list of human-readable problems;
 * an empty list means the record is acceptable. Kept dependency-free on purpose.
 */
export function validateTaskRecord(value, expectedTaskID) {
    const problems = [];
    if (!value || typeof value !== "object" || Array.isArray(value))
        return ["Task record must be a JSON object"];
    const task = value;
    onlyKeys(task, ["id", "title", "goal", "doneWhen", "policy", "status", "phase", "decisions", "engineeringRisk", "verification", "review", "blocker", "cancelReason", "nextAction"], "task", problems);
    if (typeof task.id !== "string" || !TASK_ID_PATTERN.test(task.id))
        problems.push("id must use 1-128 letters, digits, hyphens or underscores");
    else if (expectedTaskID !== undefined && task.id !== expectedTaskID)
        problems.push(`id ${task.id} does not match ${expectedTaskID}`);
    if (typeof task.title !== "string" || !task.title.trim())
        problems.push("title is required");
    if (typeof task.goal !== "string" || !task.goal.trim())
        problems.push("goal is required");
    if (!nonemptyStrings(task.doneWhen) || new Set(task.doneWhen).size !== task.doneWhen.length)
        problems.push("doneWhen must contain unique nonempty strings");
    if (!oneOf(MODES, task.policy))
        problems.push("policy must be fast, balanced or strict");
    if (!oneOf(STATUSES, task.status))
        problems.push("status is invalid");
    if (!oneOf(PHASES, task.phase))
        problems.push("phase is invalid");
    if (!nonemptyStrings(task.decisions))
        problems.push("decisions must be an array of strings");
    if (task.engineeringRisk !== undefined && !oneOf(ENGINEERING_RISKS, task.engineeringRisk))
        problems.push("engineeringRisk must be quick, standard or strict");
    const verification = task.verification;
    if (!verification || typeof verification !== "object" || Array.isArray(verification))
        problems.push("verification object is required");
    else {
        const record = verification;
        onlyKeys(record, ["status", "summary", "checks", "limitations", "notApplicableReason", "evidence", "nonFileChecks"], "verification", problems);
        if (record.notApplicableReason !== undefined && (typeof record.notApplicableReason !== "string" || !record.notApplicableReason.length))
            problems.push("verification.notApplicableReason must be nonempty");
        if (!oneOf(VERIFICATION_STATUSES, record.status))
            problems.push("verification.status is invalid");
        if (typeof record.summary !== "string")
            problems.push("verification.summary must be a string");
        if (!isStringArray(record.checks))
            problems.push("verification.checks must be an array of strings");
        if (!isStringArray(record.limitations))
            problems.push("verification.limitations must be an array of strings");
        const passedByNonFile = Array.isArray(record.nonFileChecks) && record.nonFileChecks.length > 0 && record.nonFileChecks.every(check => check && typeof check === "object" && ["passed", "not_applicable"].includes(String(check.status)));
        if (record.status === "passed" && (typeof record.summary !== "string" || !record.summary.trim() || !isStringArray(record.checks) || (!record.checks.some(c => c.trim()) && !passedByNonFile)))
            problems.push("passed verification requires summary and checks");
        if (record.evidence !== undefined) {
            const e = record.evidence;
            const scope = e && e.scope;
            const emptyAllowed = scope && typeof scope === "object" && !Array.isArray(scope) && scope.kind === "non_file";
            if (!e || typeof e !== "object" || Array.isArray(e) || typeof e.root !== "string" || !e.root.length || (e.memoryRoot !== undefined && (typeof e.memoryRoot !== "string" || !e.memoryRoot.length)) || !nonemptyStrings(e.paths) || new Set(e.paths).size !== e.paths.length || e.paths.some(path => !isSafeRelativePath(path)) || (!e.paths.length && !emptyAllowed) || typeof e.digest !== "string" || !/^[a-f0-9]{64}$/.test(e.digest))
                problems.push("verification.evidence is invalid");
            if (e && typeof e === "object" && !Array.isArray(e))
                onlyKeys(e, ["root", "memoryRoot", "paths", "digest", "scope"], "verification.evidence", problems);
            if (e?.scope !== undefined)
                validateScope(e.scope, problems);
        }
        if (record.nonFileChecks !== undefined)
            validateNonFileChecks(record.nonFileChecks, "verification.nonFileChecks", problems);
        if (Array.isArray(record.nonFileChecks) && record.nonFileChecks.some((check) => check && typeof check === "object" && !["passed", "not_applicable"].includes(String(check.status)))) {
            if (["passed", "not_applicable"].includes(String(record.status)))
                problems.push("passed verification cannot contain unfinished non-file checks");
        }
        if (record.status === "not_applicable" && (typeof record.notApplicableReason !== "string" || !record.notApplicableReason.trim())) {
            problems.push("not_applicable verification requires notApplicableReason");
        }
    }
    if (task.review !== undefined) {
        const review = task.review;
        if (!review || typeof review !== "object" || Array.isArray(review))
            problems.push("review must be an object when present");
        else {
            const record = review;
            onlyKeys(record, ["verdict", "findings", "repairRounds"], "review", problems);
            if (!oneOf(REVIEW_VERDICTS, record.verdict))
                problems.push("review.verdict is invalid");
            if (!Array.isArray(record.findings))
                problems.push("review.findings must be an array");
            else {
                for (const finding of record.findings) {
                    const item = finding;
                    if (item && typeof item === "object" && !Array.isArray(item))
                        onlyKeys(item, ["severity", "requirement", "location", "problem", "requiredChange"], "review.finding", problems);
                    if (!item || typeof item !== "object" || Array.isArray(item) || !oneOf(FINDING_SEVERITIES, item.severity) ||
                        ["requirement", "location", "problem", "requiredChange"].some((key) => typeof item[key] !== "string" || !String(item[key]).trim())) {
                        problems.push("review.findings entries must carry severity, requirement, location, problem and requiredChange");
                        break;
                    }
                }
            }
            if (!Number.isInteger(record.repairRounds) || record.repairRounds < 0 || record.repairRounds > 2) {
                problems.push("review.repairRounds must be an integer from 0 to 2");
            }
        }
    }
    for (const key of ["blocker", "cancelReason", "nextAction"]) {
        if (task[key] !== undefined && (typeof task[key] !== "string" || (key !== "nextAction" && !task[key].length)))
            problems.push(`${key} must be a string when present`);
    }
    // Cross-field invariants from the Task state machine.
    if (task.policy === "strict" && isStringArray(task.doneWhen) && !task.doneWhen.some(v => v.trim()))
        problems.push("strict Tasks require at least one doneWhen criterion");
    if (task.status === "blocked" && (typeof task.blocker !== "string" || !task.blocker.trim()))
        problems.push("blocked Tasks require a blocker");
    if (task.status === "cancelled" && (typeof task.cancelReason !== "string" || !task.cancelReason.trim()))
        problems.push("cancelled Tasks require a cancelReason");
    if (task.phase === "complete" && task.status !== "completed")
        problems.push("complete phase requires completed status");
    if (task.status === "completed" && task.phase !== "complete")
        problems.push("completed Tasks must be in phase complete");
    if (task.phase === "review" && task.policy !== "strict")
        problems.push("only strict Tasks enter the review phase");
    if (task.phase === "review" && task.review === undefined)
        problems.push("review phase requires a review object");
    const verificationState = task.verification;
    const review = task.review;
    if (["review", "complete"].includes(String(task.phase)) && !["passed", "not_applicable"].includes(String(verificationState?.status)))
        problems.push("review or complete requires sufficient verification");
    if (task.policy !== "strict" && review !== undefined)
        problems.push("only strict Tasks may have review records");
    if (task.policy === "strict" && task.phase === "complete" && review?.verdict !== "go")
        problems.push("strict completion requires reviewer go");
    if (review && ["conditional", "no-go"].includes(String(review.verdict)) && Array.isArray(review.findings) && !review.findings.length)
        problems.push("conditional or no-go requires findings");
    if (review && ["go", "pending"].includes(String(review.verdict)) && Array.isArray(review.findings) && review.findings.length)
        problems.push("go or pending requires no findings");
    return problems;
}
/** New writes must also satisfy the unchanged published JSON Schema. The read
 * validator intentionally recognizes the existing Core's non-file-only legacy
 * representations (empty evidence paths or empty checks with structured checks).
 * Do not rewrite historical Task records to remove these differences. */
export function validateTaskRecordForWrite(value, expectedTaskID) {
    const problems = validateTaskRecord(value, expectedTaskID);
    if (problems.length)
        return problems;
    const verification = value.verification;
    if (verification.evidence && !verification.evidence.paths.length)
        problems.push("Task Schema requires nonempty verification.evidence.paths when evidence is present");
    if (verification.status === "passed" && !verification.checks.length)
        problems.push("Task Schema requires nonempty verification.checks for passed verification");
    return problems;
}
