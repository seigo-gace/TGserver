"""Reflect ZERO registration files through the existing production Compose project."""
import hashlib
import json
import os
import pathlib
import re
import subprocess
import time

NAMES = {'tgs': 'tgserver-tgs-1', 'conversation-collector': 'tgserver-conversation-collector-1'}
FILES = {'registry': 'storage-registry.json', 'state': '.tgs-state/topics.json',
         'map': '.github/tgserver-zero-project-map.json', 'manifest': 'collector/server-log-projects.json'}
TARGETS = {'tgs': {'registry': '/app/storage-registry.json', 'map': '/app/.github/tgserver-zero-project-map.json'},
           'conversation-collector': {'registry': '/sources/storage-registry.json', 'manifest': '/app/server-log-projects.json'}}


def run(args, timeout=120):
    result = subprocess.run([str(a) for a in args], capture_output=True, timeout=timeout)
    if result.returncode:
        # Do not echo Compose environment, provider diagnostics or command output.
        code = re.search(r'^(?:REGISTRATION_ERROR|REGISTRATION_WORKFLOW_ERROR|TOPIC_PROVISION_ERROR)=([A-Z_]+)\r?$', result.stderr.decode(errors='replace'), re.MULTILINE)
        if code:
            raise RuntimeError(code.group(1))
        raise RuntimeError('RUNTIME_COMMAND_FAILED')
    return result.stdout


def content_hash(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def desired(root):
    docs = {key: json.loads((root / filename).read_text()) for key, filename in FILES.items()}
    return docs, {key: content_hash(value) for key, value in docs.items()}


def inspect_services():
    result = {}
    for service, name in NAMES.items():
        info = json.loads(run(['docker', 'inspect', name]))[0]
        labels = info['Config']['Labels']
        if labels.get('com.docker.compose.service') != service or labels.get('com.docker.compose.project') != 'tgserver':
            raise RuntimeError('COMPOSE_OWNER_MISMATCH')
        if not info['State']['Running'] or info['HostConfig']['NetworkMode'] != 'host':
            raise RuntimeError('RESIDENT_RUNTIME_REQUIRED')
        result[service] = info
    return result


def read_container(service, filename):
    return run(['docker', 'exec', NAMES[service], 'cat', filename], timeout=15)


def health():
    return json.loads(run(['docker', 'exec', NAMES['tgs'], 'node', '-e',
                          "fetch('http://127.0.0.1:3000/health',{signal:AbortSignal.timeout(5000)}).then(async r=>{if(!r.ok)process.exit(2);console.log(JSON.stringify(await r.json()))}).catch(()=>process.exit(3))"], timeout=10))


def status(root):
    docs, hashes = desired(root)
    services = inspect_services()
    file_matches = {}
    for service, targets in TARGETS.items():
        file_matches[service] = {key: content_hash(json.loads(read_container(service, filename))) == hashes[key]
                                 for key, filename in targets.items()}
    loaded = health().get('registration', {})
    tgs_matches = loaded.get('schema') == 'tgzero.loaded-registration.v1' and all(
        loaded.get(key + '_sha256') == hashes[key] for key in ('registry', 'state', 'map'))
    try:
        observed = json.loads((root / '.tgs-state/conversation-collector/server-log-status.json').read_text())
        collector_matches = ({row['container']: row['project'] for row in observed['sources']} == docs['manifest']
                             and 0 <= time.time() - observed['observed_at'] < 90)
    except (OSError, ValueError, KeyError, TypeError):
        collector_matches = False
    return {'schema': 'tgzero.registration-runtime.v1', 'tgs_loaded_registration': 'MATCH' if tgs_matches else 'NOT_MATCHED',
            'collector_loaded_manifest': 'MATCH' if collector_matches else 'NOT_MATCHED', 'mounted_files': file_matches,
            'ready': bool(tgs_matches and collector_matches and all(all(v.values()) for v in file_matches.values())),
            'source_hashes': hashes, 'container_ids': {s: i['Id'] for s, i in services.items()},
            'producer_raw_search_e2e': 'NOT_VERIFIED_BY_REGISTRATION'}


def validate_compose(config, actual):
    """Registration may change only managed file sources and the explicitly selected image."""
    for service, before in actual.items():
        after = config['services'][service]
        if after.get('network_mode') != 'host' or after.get('restart') != 'unless-stopped':
            raise RuntimeError('COMPOSE_RESIDENCY_DRIFT')
        current_env = dict(v.split('=', 1) for v in before['Config']['Env'])
        for key, value in after.get('environment', {}).items():
            if current_env.get(key) != str(value):
                raise RuntimeError('UNRELATED_ENVIRONMENT_DRIFT')
        old_mounts = {v['Destination']: v for v in before['Mounts']}
        new_mounts = {v['target']: v for v in after.get('volumes', [])}
        allowed = set(TARGETS[service].values())
        added = new_mounts.keys() - old_mounts.keys()
        if old_mounts.keys() - new_mounts.keys() or added - allowed:
            raise RuntimeError('UNRELATED_MOUNT_DRIFT')
        # A manifest may currently live inside the read-only /app directory mount.
        # Add only its explicit managed file mount, leaving that directory intact.
        if any(new_mounts[target].get('type') != 'bind' or not new_mounts[target].get('read_only') for target in added):
            raise RuntimeError('UNRELATED_MOUNT_DRIFT')
        for target, old in old_mounts.items():
            new = new_mounts[target]
            if (new.get('type') != old['Type'] or bool(new.get('read_only', False)) != (not old['RW']) or
                    (target not in allowed and new.get('source') != old['Source'])):
                raise RuntimeError('UNRELATED_MOUNT_DRIFT')


def save_private(filename, value):
    raw = json.dumps(value, ensure_ascii=False, indent=2).encode() + b'\n'
    temp = filename.with_name(filename.name + '.tmp')
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, filename)
        directory = os.open(filename.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if temp.exists():
            temp.unlink()


def reflect(root, private, image=None, dry_run=False):
    before = status(root)
    actual = inspect_services()
    selected_image = image or actual['tgs']['Image']
    changed = []
    if before['tgs_loaded_registration'] != 'MATCH' or not all(before['mounted_files']['tgs'].values()) or selected_image != actual['tgs']['Image']:
        changed.append('tgs')
    if before['collector_loaded_manifest'] != 'MATCH' or not all(before['mounted_files']['conversation-collector'].values()):
        changed.append('conversation-collector')
    if not changed:
        return {**before, 'recreated_services': []}
    # A legacy image cannot prove which registration the running process loaded.
    run(['docker', 'run', '--rm', '--network=none', '--entrypoint', 'node', selected_image,
         '-e', "require('/app/dist/storage/registration-snapshot.js')"], timeout=15)
    files = actual['conversation-collector']['Config']['Labels']['com.docker.compose.project.config_files'].split(',')
    # Replace our previous registration override; do not accumulate deployment layers.
    retained = []
    for file in files:
        try:
            owned = json.loads(pathlib.Path(file).read_text()).get('x-gace-registration-owner') == 'TGserver ZERO'
        except (OSError, ValueError, AttributeError):
            owned = False
        if not owned:
            retained.append(file)
    files = retained
    if not files or any(not pathlib.Path(file).is_file() for file in files):
        raise RuntimeError('CURRENT_COMPOSE_FILES_UNAVAILABLE')
    command = ['docker', 'compose', '--project-directory', root, '-p', 'tgserver']
    for file in files:
        command += ['-f', file]
    env_gid = str(os.stat('/var/run/docker.sock').st_gid)
    # Existing Compose requires this host-derived value. Never replace a common HOME variable.
    command = ['env', 'DOCKER_SOCKET_GID=' + env_gid] + command
    override = {'x-gace-registration-owner': 'TGserver ZERO', 'services': {}}
    rollback = {'x-gace-registration-owner': 'TGserver ZERO', 'services': {}}
    for service in NAMES:
        mounts, old_mounts = [], []
        for key, target in TARGETS[service].items():
            mounts.append({'type': 'bind', 'source': str(root / FILES[key]), 'target': target, 'read_only': True})
            backup = private / (service + '-' + key + '.before.json')
            if backup.exists():
                # Repeated reflection must not replace the first rollback evidence.
                backup = private / (service + '-' + key + '-' + str(time.time_ns()) + '.before.json')
            save_private(backup, json.loads(read_container(service, target)))
            old_mounts.append({'type': 'bind', 'source': str(backup), 'target': target, 'read_only': True})
        override['services'][service] = {'image': selected_image if service == 'tgs' else actual[service]['Image'], 'volumes': mounts}
        rollback['services'][service] = {'image': actual[service]['Image'], 'volumes': old_mounts}
    candidate, prior = private / 'compose-registration.json', private / 'compose-rollback.json'
    save_private(candidate, override)
    save_private(prior, rollback)
    proposed = command + ['-f', candidate]
    config = json.loads(run(proposed + ['config', '--format', 'json']))
    validate_compose(config, actual)
    # Recheck immediately before mutation; Source and runtime cannot change behind this plan.
    if desired(root)[1] != before['source_hashes'] or any(inspect_services()[s]['Id'] != i['Id'] for s, i in actual.items()):
        raise RuntimeError('REGISTRATION_RUNTIME_CHANGED')
    save_private(private / 'reflect-before.json', before)
    if dry_run:
        return {'mode': 'PLAN_ONLY', 'validated': True, 'services_to_recreate': changed, 'source_hashes': before['source_hashes']}
    try:
        run(proposed + ['up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate'] + changed)
        for _ in range(30):
            try:
                after = status(root)
                if after['ready']:
                    save_private(private / 'reflect-after.json', after)
                    return {**after, 'recreated_services': changed}
            except (RuntimeError, ValueError):
                pass
            time.sleep(2)
        raise RuntimeError('LOADED_REGISTRATION_VERIFICATION_FAILED')
    except (RuntimeError, subprocess.TimeoutExpired):
        # Existing Topic IDs and durable state are retained, including newly created ones.
        run(command + ['-f', prior, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate'] + changed)
        raise RuntimeError('REGISTRATION_REFLECT_FAILED_RUNTIME_ROLLED_BACK') from None
