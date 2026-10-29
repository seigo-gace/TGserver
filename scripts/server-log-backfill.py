#!/usr/bin/env python3
"""Finite ZERO capture/admission through the same engine as the resident collector.

One invocation captures, confirms existing receipts and admits at most one bounded
batch. It never drains an entire outbox or bypasses its active owner's lock.
"""
import argparse
import datetime
import json
import pathlib
import re
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'collector'))
from server_log_forwarder import ServerLogForwarder


def parse_since(value):
    if re.fullmatch(r'(?:\d+(?:\.\d+)?[smhd])+', value):
        seconds = sum(float(n) * {'s': 1, 'm': 60, 'h': 3600, 'd': 86400}[unit]
                      for n, unit in re.findall(r'(\d+(?:\.\d+)?)([smhd])', value))
        return max(0, int(time.time() - seconds))
    try:
        stamp = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
        if stamp.tzinfo is None:
            raise ValueError('timezone required')
        if stamp.timestamp() > time.time():
            raise ValueError('future timestamp')
        return int(stamp.timestamp())
    except ValueError:
        raise argparse.ArgumentTypeError('since must be a duration (24h, 1h30m) or past timezone-qualified ISO timestamp') from None


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--manifest', type=pathlib.Path, required=True)
    parser.add_argument('--outbox', type=pathlib.Path, required=True)
    parser.add_argument('--since', type=parse_since, default='24h')
    parser.add_argument('--registry', type=pathlib.Path, default=ROOT / 'storage-registry.json')
    parser.add_argument('--receipts', type=pathlib.Path, default=ROOT / '.tgs-state')
    parser.add_argument('--archived-receipts', type=pathlib.Path, default=ROOT / 'archive/receipts')
    parser.add_argument('--url', default='http://127.0.0.1:3000')
    parser.add_argument('--capture-only', action='store_true')
    args = parser.parse_args(argv)
    args.outbox.parent.mkdir(parents=True, exist_ok=True)
    queue = ServerLogForwarder(args.outbox.parent, args.manifest, args.registry,
                               args.receipts, args.url, args.archived_receipts,
                               outbox_path=args.outbox, initial_since=args.since)
    try:
        queue.tick(submit=not args.capture_only)
        status = json.loads(queue.status_path.read_text())
        print(json.dumps({'queue': status['queue'], 'source_errors': queue.source_errors,
                          'delivery': 'CHECK_POST_FLUSH_RECEIPTS',
                          'continuous_collection': False, 'bounded_cycles': 1}), flush=True)
    finally:
        queue.close()


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, ValueError) as error:
        code = str(error) if str(error) == 'FORWARDER_STATE_ALREADY_OWNED' else type(error).__name__
        print('BACKFILL_ERROR=' + code, file=sys.stderr)
        sys.exit(1)
