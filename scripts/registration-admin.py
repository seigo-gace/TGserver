#!/usr/bin/env python3
"""Explicit, resumable ZERO registration workflow; invoked through server-core."""
import argparse
import fcntl
import hashlib
import json
import os
import pathlib
import re
import subprocess

from registration_runtime import FILES, NAMES, reflect, run, save_private, status


def node(root, private, command, *args):
    argv = ['docker', 'run', '--rm', '--network=none', '--read-only', '--cap-drop=ALL',
            '--security-opt=no-new-privileges', '--user', f'{os.getuid()}:{os.getgid()}',
            '-v', f'{root}:/owner', '-v', f'{private}:/private', 'node:20-alpine',
            'node', '/owner/scripts/project-register.js', command, '--root', '/owner', *args]
    return json.loads(run(argv))


def provider(root, *arguments, private=None):
    image = json.loads(run(['docker', 'inspect', '--format', '{{json .Image}}', NAMES['tgs']]))
    mounts = ['-v', f'{root}:/owner' + (':ro' if '--verify-group' in arguments else '')]
    if private:
        mounts += ['-v', f'{private}:/private:ro']
    run(['docker', 'run', '--rm', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
         '--user', f'{os.getuid()}:{os.getgid()}', *mounts, '-w', '/owner',
         '-e', 'NODE_PATH=/app/node_modules', '-e', 'TS_NODE_TRANSPILE_ONLY=1', '--entrypoint', 'node',
         image, '-r', '/app/node_modules/ts-node/register', '/owner/scripts/topics-provision.ts', *arguments], timeout=180)


def provision(root, project, baseline):
    provider(root, '--project', project, '--confirm-live-state', '--baseline-sha256', baseline)


def verify_group(root, private, plan, group):
    registry = json.loads(plan['after']['registry']) if 'registry' in plan['after'] else json.loads((root / FILES['registry']).read_text())
    save_private(private / 'group-preflight-registry.json', registry)
    provider(root, '--verify-group', group, '--registry', '/private/group-preflight-registry.json', private=private)


def complete_topics(lookup):
    return len(lookup['topics']) == 5 and all(isinstance(v.get('topic_id'), int) and v['topic_id'] > 0
                                             for v in lookup['topics'].values())


def workflow(root, private, request, kind='project', call=node, create=provision, reload=reflect, check_group=verify_group):
    digest = hashlib.sha256(json.dumps(request, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    record_path = private / 'operation.json'
    if record_path.exists():
        record = json.loads(record_path.read_text())
        if record.get('schema') != 'tgzero.registration-operation.v1' or record.get('request_sha256') != digest or record.get('kind') != kind:
            raise RuntimeError('OPERATION_REQUEST_CONFLICT')
    else:
        save_private(private / 'request.json', request)
        plan_path = private / 'plan.json'
        if plan_path.exists():
            plan = json.loads(plan_path.read_text())
            if plan.get('request') != request or plan.get('kind') != kind:
                raise RuntimeError('OPERATION_PLAN_CONFLICT')
            planned = {**plan['summary'], 'plan_sha256': hashlib.sha256(plan_path.read_bytes()).hexdigest()}
        else:
            planned = call(root, private, 'plan-' + kind, '--request', '/private/request.json', '--plan', '/private/plan.json')
            plan = json.loads(plan_path.read_text())
        current = json.loads((root / FILES['registry']).read_text())
        record = {'schema': 'tgzero.registration-operation.v1', 'request_sha256': digest, 'kind': kind,
                  'phase': 'PLANNED', 'plan_sha256': planned['plan_sha256'], 'project_id': planned.get('project_id'),
                  'group': planned.get('group'), 'new_project': planned.get('project_id') not in current['projects'] if kind == 'project' else False}
        save_private(record_path, record)  # provenance is durable BEFORE any Source or provider writes
    if (root / '.tgs-state/registration-transaction.json').exists():
        pending = json.loads((root / '.tgs-state/registration-transaction.json').read_text())
        if pending.get('request') != request or pending.get('kind') != kind:
            raise RuntimeError('OTHER_REGISTRATION_TRANSACTION_PENDING')
        call(root, private, 'recover')
    if kind == 'group':
        check_group(root, private, json.loads((private / 'plan.json').read_text()), record['group'])
    if record['phase'] == 'PLANNED':
        plan = json.loads((private / 'plan.json').read_text())
        # A crash may have applied Source without advancing the operation record.
        applied = bool(plan['after']) and all((root / FILES[key]).read_text() == value for key, value in plan['after'].items())
        if not applied:
            call(root, private, 'apply', '--plan', '/private/plan.json', '--digest', record['plan_sha256'])
        record['phase'] = 'SOURCE_APPLIED'
        save_private(record_path, record)
    topic_count = 0
    if kind == 'project':
        lookup_args = ['--repo', request['repo'], '--stream', request.get('stream', 'default'), '--project', record['project_id']]
        lookup = call(root, private, 'lookup', *lookup_args)
        if not complete_topics(lookup):
            if not record['new_project']:
                raise RuntimeError('EXISTING_TOPICS_REQUIRE_HISTORY_RECONCILIATION')
            record['phase'] = 'TOPICS_PENDING'
            save_private(record_path, record)
            create(root, record['project_id'], lookup['state_sha256'])
            lookup = call(root, private, 'lookup', *lookup_args)
            if not complete_topics(lookup):
                raise RuntimeError('TOPIC_REGISTRATION_INCOMPLETE')
        topic_count = len(lookup['topics'])
    record['phase'] = 'TOPICS_VERIFIED'
    save_private(record_path, record)
    runtime = reload(root, private)
    if not runtime.get('ready'):
        raise RuntimeError('RUNTIME_REGISTRATION_NOT_VERIFIED')
    record['phase'] = 'RUNTIME_VERIFIED'
    save_private(record_path, record)
    return {'status': 'REGISTRATION_RUNTIME_VERIFIED', 'project_id': record['project_id'], 'group': record['group'],
            'topic_routes': topic_count, 'recreated_services': runtime['recreated_services'],
            'producer_raw_search_e2e': 'NOT_VERIFIED_BY_REGISTRATION'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['register', 'register-group', 'reflect', 'runtime-status'])
    parser.add_argument('--root', type=pathlib.Path, default=pathlib.Path(__file__).resolve().parent.parent)
    parser.add_argument('--request', type=pathlib.Path)
    parser.add_argument('--operation-dir', type=pathlib.Path)
    parser.add_argument('--image')
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    root = args.root.resolve(strict=True)
    if args.action == 'runtime-status':
        return status(root)
    if args.dry_run and args.action != 'reflect':
        raise RuntimeError('DRY_RUN_REQUIRES_REFLECT')
    if args.image and not re.fullmatch(r'sha256:[a-f0-9]{64}', args.image):
        raise RuntimeError('EXACT_RUNTIME_IMAGE_REQUIRED')
    request = json.loads(args.request.read_text()) if args.action.startswith('register') and args.request else None
    if args.action.startswith('register') and not isinstance(request, dict):
        raise RuntimeError('REQUEST_REQUIRED')
    identity = hashlib.sha256(json.dumps(request, sort_keys=True, ensure_ascii=False).encode()).hexdigest() if request else 'runtime-reflect'
    private = (args.operation_dir or root / '.tgs-state/registration-operations' / identity).absolute()
    private.mkdir(parents=True, mode=0o700, exist_ok=True)
    if private.is_symlink() or private.stat().st_mode & 0o077:
        raise RuntimeError('PRIVATE_OPERATION_DIRECTORY_REQUIRED')
    with (root / '.tgs-state/registration-workflow.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('REGISTRATION_WORKFLOW_BUSY') from None
        if args.action == 'reflect':
            return reflect(root, private, args.image, args.dry_run)
        if args.image:
            raise RuntimeError('IMAGE_OVERRIDE_REQUIRES_EXPLICIT_REFLECT')
        return workflow(root, private, request, 'group' if args.action == 'register-group' else 'project')


if __name__ == '__main__':
    try:
        print(json.dumps(main(), ensure_ascii=False, indent=2))
    except (RuntimeError, OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as error:
        code = str(error) if isinstance(error, RuntimeError) and re.fullmatch(r'[A-Z_]+', str(error)) else type(error).__name__
        print('REGISTRATION_WORKFLOW_ERROR=' + code, file=__import__('sys').stderr)
        raise SystemExit(1)
