#!/usr/bin/env python3
"""Explicit finite ZERO migration job. No daemon, secret or topic creation.

Manifest maps operator-confirmed production containers to registered Project IDs.
Redact before durable SQLite insertion. Gateway migration is a separate change;
this operational catch-up deliberately uses the existing ZERO bulk contract.
"""
import argparse
import datetime
import hashlib
import json
import pathlib
import re
import sqlite3
import subprocess
import sys
import urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'collector'))
from server_log_forwarder import build_log


def capture(db, manifest, since):
    for name, project in manifest.items():
        if not re.fullmatch(r'[A-Za-z0-9_.-]+', name) or not re.fullmatch(r'P\d+', project):
            raise ValueError('invalid manifest')
        result = subprocess.run(['docker', 'logs', '--timestamps', '--since', since, name],
                                capture_output=True, text=True, check=True)
        rows = []
        for stream, output in (('stdout', result.stdout), ('stderr', result.stderr)):
            for line in output.splitlines():
                timestamp, _, body = line.partition(' ')
                try:
                    datetime.datetime.fromisoformat(timestamp.replace('Z', '+00:00'))
                except ValueError:
                    continue
                identity, payload = build_log(name, project, line, stream)
                rows.append((identity, json.dumps(payload, ensure_ascii=False)))
        with db:
            db.executemany('INSERT OR IGNORE INTO records(id,payload) VALUES(?,?)', rows)
        print(json.dumps({'container': name, 'project': project, 'captured_lines': len(rows)}), flush=True)


def submit(db, url):
    rows = db.execute('SELECT id,payload FROM records WHERE hash IS NULL LIMIT 100').fetchall()
    while rows:
        request = urllib.request.Request(url.rstrip('/') + '/ingest/bulk',
            data=json.dumps({'logs': [json.loads(p) for _, p in rows]}).encode(),
            headers={'Content-Type': 'application/json'})
        result = json.load(urllib.request.urlopen(request, timeout=45))['results']
        if len(result) != len(rows) or any(r.get('status') not in ('accepted', 'duplicate') for r in result):
            raise RuntimeError('bulk receipt rejected; unconfirmed rows retained')
        with db:
            for (identity, _), receipt in zip(rows, result):
                db.execute('UPDATE records SET hash=? WHERE id=?', (receipt['hash'], identity))
        rows = db.execute('SELECT id,payload FROM records WHERE hash IS NULL LIMIT 100').fetchall()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--manifest', type=pathlib.Path, required=True)
    parser.add_argument('--outbox', type=pathlib.Path, required=True)
    parser.add_argument('--since', default='24h')
    parser.add_argument('--url', default='http://127.0.0.1:3000')
    args = parser.parse_args()
    args.outbox.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(args.outbox)
    args.outbox.chmod(0o600)
    db.execute('PRAGMA journal_mode=WAL')
    db.execute('PRAGMA synchronous=FULL')
    db.execute('CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY,payload TEXT NOT NULL,hash TEXT)')
    capture(db, json.loads(args.manifest.read_text()), args.since)
    submit(db, args.url)
    print(json.dumps({'captured': db.execute('SELECT count(*) FROM records').fetchone()[0],
                      'pending_http': db.execute('SELECT count(*) FROM records WHERE hash IS NULL').fetchone()[0],
                      'delivery': 'HTTP_ACCEPTANCE_ONLY_CHECK_FLUSH_RECEIPTS',
                      'continuous_collection': False}), flush=True)


if __name__ == '__main__':
    main()
