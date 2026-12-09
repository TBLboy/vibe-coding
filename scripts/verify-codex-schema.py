#!/usr/bin/env python3
"""Optional independent Draft 2020-12 oracle (dev only: Python jsonschema).
Run after npm run build:codex. No Codex host, network or user data is used.
"""
from copy import deepcopy
from pathlib import Path
import json
import os
import subprocess
import tempfile
from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parent.parent
SCHEMA = json.loads((ROOT / 'schemas/task.schema.json').read_text(encoding='utf-8'))
Draft202012Validator.check_schema(SCHEMA)
validator = Draft202012Validator(SCHEMA)
cli = ROOT / 'codex-plugin/scripts/vibe.mjs'
records = []

with tempfile.TemporaryDirectory(prefix='vibe-schema-') as temp:
    base = Path(temp)
    project = base / 'project'
    project.mkdir()
    env = dict(os.environ, CODEX_HOME=str(base / 'home'), NODE_OPTIONS='')
    data = base / 'input.json'
    def run(group, action, args):
        data.write_text(json.dumps({'workspaceRoot': str(project), **args}), encoding='utf-8')
        proc = subprocess.run(['node', str(cli), group, action, '--input', str(data)], env=env, cwd=base, capture_output=True, text=True, check=True)
        out = json.loads(proc.stdout)
        assert out['ok'], out
        if 'task' in out:
            task = out['task']
            validator.validate(task)
            persisted = json.loads((project / '.vibe/tasks' / (task['id'] + '.json')).read_text(encoding='utf-8'))
            assert task == persisted
            records.append(task)
        return out
    preview = run('project', 'prepare-init', {})
    run('project', 'apply-init', {'previewToken': preview['previewToken'], 'userApproved': True})
    (project / 'fixture.txt').write_text('observed fixture\n', encoding='utf-8')
    def start(task_id, policy):
        return run('task', 'start', {'task': {'id': task_id, 'title': task_id, 'goal': 'Schema oracle fixture', 'policy': policy, 'doneWhen': ['observable outcome']}})
    def step(current, event):
        return run('task', 'transition', {'taskId': current['task']['id'], 'expectedTaskDigest': current['taskDigest'], 'event': event})
    for policy in ['fast', 'balanced', 'strict']:
        cur = start(policy, policy)
        cur = step(cur, {'type': 'begin_implementation'})
        cur = step(cur, {'type': 'record_decision', 'decision': 'Keep schema unchanged'})
        cur = step(cur, {'type': 'begin_verification', 'scope': {'kind': 'files'}, 'evidence': {'paths': ['fixture.txt']}})
        cur = step(cur, {'type': 'verification_failed', 'summary': 'fixture failure branch', 'checks': ['negative branch']})
        cur = step(cur, {'type': 'block', 'reason': 'fixture user decision'})
        cur = step(cur, {'type': 'resume', 'nextAction': 'recheck'})
        cur = step(cur, {'type': 'begin_verification', 'scope': {'kind': 'files'}, 'evidence': {'paths': ['fixture.txt']}})
        assert (project / 'fixture.txt').read_text(encoding='utf-8') == 'observed fixture\n'
        cur = step(cur, {'type': 'verification_passed', 'summary': 'fixture readback', 'checks': ['fixture contents equal expected']})
        if policy == 'strict':
            # Simulated verdict to exercise the CLI contract, not a native child test.
            cur = run('task', 'apply-review', {'taskId': cur['task']['id'], 'expectedTaskDigest': cur['taskDigest'], 'reviewerAgentId': 'fixture-child-not-a-real-host', 'reviewedTaskDigest': cur['reviewBinding']['taskDigest'], 'reviewedEvidenceDigest': cur['reviewBinding']['evidenceDigest'], 'review': {'verdict': 'go', 'findings': [], 'requiresUserDecision': False}})
        assert cur['task']['status'] == 'completed'
    cur = start('non-file', 'balanced')
    cur = step(cur, {'type': 'begin_implementation'})
    check = {'name': 'fixture observation', 'target': 'fixture', 'revision': 'r1', 'status': 'not_run', 'result': '', 'limitations': ['simulated external check']}
    cur = step(cur, {'type': 'begin_verification', 'scope': {'kind': 'non_file'}, 'nonFileChecks': [check]})
    cur = step(cur, {'type': 'verification_passed', 'summary': 'fixture result', 'nonFileChecks': [{**check, 'status': 'passed', 'result': 'simulated observable result'}]})
    assert cur['task']['status'] == 'completed'

# Independently compare the shared write validator against the unchanged schema.
base_task = next(t for t in records if t['id'] == 'strict' and t['phase'] == 'complete')
mutations = []
def mutate(path, value):
    new = deepcopy(base_task)
    cursor = new
    for key in path[:-1]:
        cursor = cursor[key]
    cursor[path[-1]] = value
    mutations.append(new)
for path, value in [
    (['doneWhen'], ['same', 'same', '']), (['doneWhen'], []), (['title'], ''), (['goal'], ''),
    (['id'], '../bad'), (['decisions'], ['']), (['policy'], 'bad'), (['status'], 'bad'),
    (['phase'], 'bad'), (['owner'], 'codex'), (['engineeringRisk'], 'bad'),
    (['verification', 'unknown'], True), (['verification', 'status'], 'bad'),
    (['verification', 'summary'], ''), (['verification', 'checks'], []),
    (['verification', 'limitations'], None), (['verification', 'evidence', 'paths'], []),
    (['verification', 'evidence', 'paths'], ['a', 'a']), (['verification', 'evidence', 'digest'], 'bad'),
    (['verification', 'evidence', 'root'], ''), (['verification', 'evidence', 'scope', 'kind'], 'bad'),
    (['verification', 'evidence', 'scope', 'extra'], True), (['review', 'repairRounds'], 3),
    (['review', 'verdict'], 'conditional'), (['review', 'findings'], [{'severity': 'major'}]),
    (['review', 'unknown'], True), (['nextAction'], 42), (['cancelReason'], ''),
]:
    mutate(path, value)
for invalid in mutations:
    assert not validator.is_valid(invalid), invalid
module = (ROOT / 'codex-plugin/dist/runtime/core/task-record.js').as_uri()
code = f'import {{validateTaskRecordForWrite}} from {json.dumps(module)}; import {{readFileSync}} from "node:fs"; console.log(JSON.stringify(JSON.parse(readFileSync(0,"utf8")).map(x => validateTaskRecordForWrite(x))));'
result = subprocess.run(['node', '--input-type=module', '-e', code], input=json.dumps(records + mutations), text=True, capture_output=True, check=True)
problems = json.loads(result.stdout)
assert all(not x for x in problems[:len(records)]), problems[:len(records)]
assert all(x for x in problems[len(records):]), problems[len(records):]
print(json.dumps({'ok': True, 'draft': '2020-12', 'actual_cli_task_snapshots_valid': len(records), 'schema_invalid_mutations_rejected': len(mutations), 'native_codex_host_tested': False}, ensure_ascii=False))
