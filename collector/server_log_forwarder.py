"""Operational stdout adapter inside the existing collector, explicitly opt-in.

Only GET Docker logs for registered manifest names. The ZERO migration queue is
durable and accepted != delivered: close records only from TG flush receipts.
"""
import datetime
import hashlib
import http.client
import json
import os
import pathlib
import re
import socket
import sqlite3
import time
import urllib.parse
import urllib.request

from devlog_producer import redact


# Exact-source format observed on live ai-llama-router (2026-10-06 UTC).
# Other sources have no prefix policy until real samples establish their format.
BRACKET_PREFIX_SOURCES = frozenset({'ai-llama-router'})
LEVELS = frozenset({'error', 'warn', 'info', 'debug', 'trace'})
MAX_PENDING_ACCEPTED = 1000
RECENT_WINDOW_SECONDS = 86400
RECENT_TURN_INTERVAL = 5


def classify_severity(name, parsed, body):
    def normalize(value):
        if not isinstance(value, str):
            return None
        value = value.lower()
        value = {'fatal': 'error', 'warning': 'warn'}.get(value, value)
        return value if value in LEVELS else None

    if isinstance(parsed, dict):
        for key in ('severity', 'level'):
            level = normalize(parsed.get(key))
            if level:
                return level, 'native'
    if name in BRACKET_PREFIX_SOURCES:
        prefix = re.match(r'^\[(ERROR|WARN|INFO|DEBUG|TRACE)\](?:\s|$)', body)
        if prefix:
            return prefix[1].lower(), 'explicit_prefix'
    return 'info', 'fallback'


def contains_transcript(value):
    if isinstance(value, dict):
        return any(k.lower() in ('messages', 'prompt', 'model_response', 'request_body')
                   or contains_transcript(v) for k, v in value.items())
    if isinstance(value, list):
        return any(contains_transcript(v) for v in value)
    return False


def build_log(name, project, line, source_stream='stdout'):
    if source_stream not in ('stdout', 'stderr'):
        raise ValueError('INVALID_SOURCE_STREAM')
    timestamp, _, body = line.partition(' ')
    datetime.datetime.fromisoformat(timestamp.replace('Z', '+00:00'))
    identity = hashlib.sha256((name + '|' + source_stream + '|' + line).encode()).hexdigest()
    try:
        parsed = json.loads(body)
    except json.JSONDecodeError:
        parsed = body
    severity, classification_basis = classify_severity(name, parsed, body)
    try:
        if re.search(r'<(?:think|analysis)>|chain.of.thought|(?:prompt|model_response)\s*[:=]', body, re.I):
            raise ValueError('privacy')
        if re.search(r'PRIVATE KEY|^\s*[A-Za-z0-9+/=]{40,}\s*$', body):
            raise ValueError('privacy')
        if contains_transcript(parsed):
            raise ValueError('privacy')
        if project == 'P009' and isinstance(parsed, str) and not re.match(r'\s*(?:\[(?:INFO|WARN|ERROR|DEBUG|TRACE)\]|(?:srv|slot|llama|common|ggml|main|print_info|load_tensors|system_info|build|time|HTTP)[A-Za-z0-9_ .:-]*)', body):
            raise ValueError('privacy')
        clean = redact(parsed)
        if isinstance(clean, str):
            clean = re.sub(r'(?i)(authorization|cookie|set-cookie)\s*[:=].*', r'\1=<REDACTED>', clean)
    except ValueError:
        clean = {'content_omitted': 'INTERNAL_REASONING_OR_TRANSCRIPT'}
    message = json.dumps({'event': 'runtime_stdout_backfill', 'event_id': identity,
                         'source_container': name, 'source_stream': source_stream,
                         'classification_basis': classification_basis,
                         'occurred_at': timestamp, 'log': clean},
                        ensure_ascii=False, separators=(',', ':'))
    return identity, {'project_id': project, 'severity': severity, 'timestamp': timestamp,
                      'hint': 'server-stdout-migration', 'message': message}


def docker_lines(name, since, socket_path='/var/run/docker.sock'):
    # No generic method/path, caller-controlled command or Docker mutation API.
    if not re.fullmatch(r'[A-Za-z0-9_.-]+', name):
        raise ValueError('INVALID_CONTAINER_NAME')
    connection = http.client.HTTPConnection('localhost', timeout=5)
    connection.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    connection.sock.settimeout(5)
    connection.sock.connect(socket_path)
    try:
        path = '/containers/' + name + '/logs?' + urllib.parse.urlencode(
            {'stdout': 1, 'stderr': 1, 'timestamps': 1, 'since': since})
        connection.request('GET', path)
        response = connection.getresponse()
        if response.status != 200:
            raise RuntimeError('DOCKER_LOG_HTTP_' + str(response.status))
        data = response.read(16 * 1024 * 1024 + 1)
        if len(data) > 16 * 1024 * 1024:
            raise RuntimeError('DOCKER_LOG_READ_LIMIT_CURSOR_RETAINED')
        chunks = []
        pending = {1: b'', 2: b''}
        while data:
            if len(data) < 8 or data[0] not in (1, 2) or data[1:4] != b'\0\0\0':
                raise RuntimeError('DOCKER_LOG_FRAME_INVALID')
            size = int.from_bytes(data[4:8], 'big')
            if len(data) < size + 8:
                raise RuntimeError('DOCKER_LOG_FRAME_TRUNCATED')
            stream_id = data[0]
            pending[stream_id] += data[8:8 + size]
            parts = pending[stream_id].split(b'\n')
            pending[stream_id] = parts.pop()
            stream = 'stdout' if stream_id == 1 else 'stderr'
            chunks.extend((stream, part.decode('utf-8', errors='replace')) for part in parts)
            data = data[8 + size:]
        for stream_id, tail in pending.items():
            if tail:
                chunks.append(('stdout' if stream_id == 1 else 'stderr',
                               tail.decode('utf-8', errors='replace')))
        return chunks
    finally:
        connection.close()


class ServerLogForwarder:
    def __init__(self, state, manifest, registry, receipts, url, archived_receipts=None):
        self.db = sqlite3.connect(pathlib.Path(state) / 'server-stdout.sqlite')
        pathlib.Path(state, 'server-stdout.sqlite').chmod(0o600)
        self.db.execute('PRAGMA journal_mode=WAL')
        self.db.execute('PRAGMA synchronous=FULL')
        self.db.execute('CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY,payload TEXT NOT NULL,hash TEXT)')
        columns = {r[1] for r in self.db.execute('PRAGMA table_info(records)')}
        for name, definition in [('attempted_at', 'INTEGER DEFAULT 0'), ('confirmed', 'INTEGER DEFAULT 0')]:
            if name not in columns:
                self.db.execute('ALTER TABLE records ADD COLUMN ' + name + ' ' + definition)
        self.db.execute('CREATE INDEX IF NOT EXISTS records_hash_lookup ON records(hash) WHERE hash IS NOT NULL')
        self.db.execute("CREATE INDEX IF NOT EXISTS records_project_queue ON records(confirmed,json_extract(payload,'$.project_id'))")
        self.db.execute("CREATE INDEX IF NOT EXISTS records_project_recent ON records(confirmed,json_extract(payload,'$.project_id'),json_extract(payload,'$.timestamp'))")
        self.db.execute('CREATE TABLE IF NOT EXISTS forwarding_schedule(id INTEGER PRIMARY KEY CHECK(id=1),turn INTEGER NOT NULL,recent_project INTEGER NOT NULL,backlog_project INTEGER NOT NULL)')
        self.db.execute('INSERT OR IGNORE INTO forwarding_schedule VALUES(1,0,0,0)')
        self.db.execute('CREATE TABLE IF NOT EXISTS cursors(name TEXT PRIMARY KEY,since INTEGER NOT NULL)')
        self.db.execute('UPDATE records SET attempted_at=? WHERE hash IS NOT NULL AND attempted_at=0', (int(time.time()),))
        self.db.commit()
        self.manifest = json.loads(pathlib.Path(manifest).read_text())
        projects = json.loads(pathlib.Path(registry).read_text())['projects']
        if any(p not in projects for p in self.manifest.values()):
            raise ValueError('UNKNOWN_PROJECT_MAPPING')
        self.receipts = pathlib.Path(receipts)
        self.url = url.rstrip('/')
        self.archived_receipts = pathlib.Path(archived_receipts) if archived_receipts else None
        self.source_errors = {}
        self.projects = sorted(projects)
        self.status_path = pathlib.Path(state) / 'server-log-status.json'
        self.last_successful_tick = None
        self.last_tick_error = None

    def select_pending(self, now, limit):
        turn, recent_project, backlog_project = self.db.execute(
            'SELECT turn,recent_project,backlog_project FROM forwarding_schedule WHERE id=1').fetchone()
        positions = {'recent': recent_project, 'backlog': backlog_project}
        caches = {'recent': {}, 'backlog': {}}
        cutoff = datetime.datetime.fromtimestamp(now - RECENT_WINDOW_SECONDS,
                    datetime.timezone.utc).isoformat().replace('+00:00', 'Z')
        predicate = "confirmed=0 AND (hash IS NULL OR attempted_at<?) AND json_extract(payload,'$.project_id')=?"
        for project in self.projects:
            caches['backlog'][project] = self.db.execute(
                'SELECT id,payload FROM records WHERE ' + predicate +
                " AND (json_extract(payload,'$.timestamp')<? OR json_extract(payload,'$.timestamp') IS NULL) ORDER BY rowid LIMIT ?",
                (now - 7200, project, cutoff, limit)).fetchall()
            caches['recent'][project] = self.db.execute(
                'SELECT id,payload FROM records WHERE ' + predicate +
                " AND json_extract(payload,'$.timestamp')>=? ORDER BY json_extract(payload,'$.timestamp') DESC,rowid DESC LIMIT ?",
                (now - 7200, project, cutoff, limit)).fetchall()
        selected, identities = [], set()
        offsets = {(lane, p): 0 for lane in caches for p in self.projects}
        def pick(lane):
            for step in range(len(self.projects)):
                index = (positions[lane] + step) % len(self.projects)
                project = self.projects[index]
                rows = caches[lane][project]
                key = lane, project
                while offsets[key] < len(rows):
                    row = rows[offsets[key]]
                    offsets[key] += 1
                    if row[0] not in identities:
                        positions[lane] = (index + 1) % len(self.projects)
                        return row
            return None
        for i in range(limit):
            preferred = 'recent' if (turn + i) % RECENT_TURN_INTERVAL == 0 else 'backlog'
            other = 'backlog' if preferred == 'recent' else 'recent'
            row = pick(preferred) or pick(other)
            if row is None:
                break
            selected.append(row)
            identities.add(row[0])
        return selected, (turn + len(selected), positions['recent'], positions['backlog'])

    def write_status(self):
        total, confirmed, unsent, accepted, last_attempt = self.db.execute(
            'SELECT count(*),coalesce(sum(confirmed=1),0),coalesce(sum(confirmed=0 AND hash IS NULL),0),'
            'coalesce(sum(confirmed=0 AND hash IS NOT NULL),0),max(attempted_at) FROM records').fetchone()
        cursors = dict(self.db.execute('SELECT name,since FROM cursors'))
        status = {'schema': 'tgzero.server-log-status.v1', 'observed_at': int(time.time()),
                  'last_successful_tick': self.last_successful_tick, 'last_tick_error': self.last_tick_error,
                  'queue': {'total': total, 'confirmed': confirmed, 'unsent': unsent,
                            'accepted_unconfirmed': accepted, 'last_attempt_at': last_attempt},
                  'sources': [{'container': n, 'project': p, 'last_observed_event_at': cursors.get(n),
                               'capture_error': self.source_errors.get(n)} for n, p in self.manifest.items()],
                  'note': 'Message timestamp is not a polling heartbeat. Confirmation includes historical receipt reconciliation.'}
        temp = self.status_path.with_suffix('.tmp')
        with temp.open('w') as stream:
            os.chmod(temp, 0o600)
            json.dump(status, stream)
        os.replace(temp, self.status_path)

    def tick(self):
        try:
            self._tick()
        except (OSError, RuntimeError, ValueError, http.client.HTTPException) as error:
            self.last_tick_error = type(error).__name__
            raise
        else:
            self.last_tick_error = None
            self.last_successful_tick = int(time.time())
        finally:
            self.write_status()

    def _tick(self):
        for name, project in self.manifest.items():
            cursor = self.db.execute('SELECT since FROM cursors WHERE name=?', (name,)).fetchone()
            since = cursor[0] if cursor else int(time.time()) - 86400
            try:
                lines = docker_lines(name, max(0, since - 2))
                latest = since
                with self.db:
                    for stream, line in lines:
                        identity, payload = build_log(name, project, line, stream)
                        self.db.execute('INSERT OR IGNORE INTO records(id,payload) VALUES(?,?)',
                                        (identity, json.dumps(payload, ensure_ascii=False)))
                        latest = max(latest, int(datetime.datetime.fromisoformat(payload['timestamp'].replace('Z', '+00:00')).timestamp()))
                    self.db.execute('INSERT INTO cursors(name,since) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET since=excluded.since', (name, latest))
                self.source_errors.pop(name, None)
            except (OSError, RuntimeError, ValueError, http.client.HTTPException) as error:
                # Retain this source's cursor and queue, but do not starve other
                # sources, receipt confirmation or delivery. Never print raw logs.
                code = str(error)
                if not re.fullmatch(r'DOCKER_LOG_[A-Z0-9_]+', code):
                    code = type(error).__name__
                if self.source_errors.get(name) != code:
                    print(f'[server-log] source={name} state=RETRY_CURSOR_RETAINED code={code}', flush=True)
                self.source_errors[name] = code
        confirmed = set()
        receipt_dirs = [self.receipts]
        if self.archived_receipts is not None:
            receipt_dirs.append(self.archived_receipts)
        for file in (file for directory in receipt_dirs for file in directory.glob('receipts-*.log')):
            for line in file.read_text().splitlines():
                candidate = line.split()[-1] if line.split() else ''
                if re.fullmatch('[a-f0-9]{16}', candidate):
                    confirmed.add(candidate)
        now = int(time.time())
        with self.db:
            self.db.executemany('UPDATE records SET confirmed=1 WHERE hash=?', [(h,) for h in confirmed])
        # Existing catch-up can take time under the real 20 messages/min limiter.
        # Leave accepted work to flush; do not amplify it with rapid resubmission.
        # Keep the historical backlog durable in SQLite instead of submitting
        # it faster than the Telegram group budget can flush into authority.
        pending = self.db.execute('SELECT count(*) FROM records WHERE confirmed=0 AND hash IS NOT NULL AND attempted_at>=?', (now - 7200,)).fetchone()[0]
        slots = max(0, MAX_PENDING_ACCEPTED - pending)
        rows, next_schedule = self.select_pending(now, min(100, slots)) if slots else ([], None)
        if rows:
            request = urllib.request.Request(self.url + '/ingest/bulk',
                data=json.dumps({'logs': [json.loads(p) for _, p in rows]}).encode(),
                headers={'Content-Type': 'application/json'})
            results = json.load(urllib.request.urlopen(request, timeout=45)).get('results')
            if not isinstance(results, list) or len(results) != len(rows):
                raise RuntimeError('ZERO_BULK_RECEIPT_INVALID')
            if any(r.get('status') not in ('accepted', 'duplicate') or not re.fullmatch('[a-f0-9]{16}', r.get('hash', '')) for r in results):
                raise RuntimeError('ZERO_BULK_RECEIPT_REJECTED')
            with self.db:
                self.db.execute('UPDATE forwarding_schedule SET turn=?,recent_project=?,backlog_project=? WHERE id=1', next_schedule)
                for (identity, _), receipt in zip(rows, results):
                    self.db.execute('UPDATE records SET hash=?,attempted_at=? WHERE id=?', (receipt['hash'], now, identity))


def from_environment(state, url):
    if os.getenv('SERVER_LOG_COLLECTION') != '1':
        return None
    return ServerLogForwarder(state, os.environ['SERVER_LOG_MANIFEST'],
                              os.environ['SERVER_LOG_REGISTRY'],
                              os.environ['SERVER_LOG_RECEIPTS'], url,
                              os.getenv('SERVER_LOG_ARCHIVED_RECEIPTS'))
