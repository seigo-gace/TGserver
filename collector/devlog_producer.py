"""Reusable stdlib producer: immutable redacted SQLite outbox -> Generic Internal Event API.

Canonical contract owner: src/ingest/development-event.ts.
No secrets are written to the outbox. No TGserver direct fallback.
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import re
import sqlite3
import sys
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

SCHEMA = "gace.development.event.v1"
GATEWAY_DESTINATION_ID = "tgserver-development-events"
GATEWAY_EVENT_TYPE = SCHEMA
GATEWAY_USER_AGENT = "G-ACE-DevLog-Relay/1.0"

GATEWAY_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
EVENT_ID = re.compile(r"^[a-f0-9]{64}$")
IDENTIFIER = re.compile(r"^[A-Za-z0-9._:/-]{1,160}$")
REPOSITORY = re.compile(r"^[^/\s]+/[^/\s]+$")
UTC_RFC3339 = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|\+00:00)$")
SOURCE_SURFACES = frozenset(("chat", "work", "codex", "cursor", "server_ai", "master_pc", "github_actions", "runtime"))
EVENT_TYPES = frozenset((
    "SESSION_START", "MASTER_INSTRUCTION", "FOUND", "FAILED", "BLOCKER", "REPLAN", "MUTATION",
    "TEST_RESULT", "COMMIT", "PUSH", "PR_UPDATE", "CI_RESULT", "APPROVAL_BOUNDARY", "DEPLOY",
    "RUNTIME_VERIFY", "SESSION_END", "HANDOFF",
))
OUTCOMES = frozenset(("PASS", "FAIL", "BLOCKED", "NOT_RUN", "NOT_VERIFIED", "OBSERVED", "UNKNOWN", "N_A"))
SEVERITIES = frozenset(("error", "warn", "info", "debug", "trace"))
ALLOWED_TOP_LEVEL = frozenset((
    "schema", "event_id", "occurred_at", "source_surface", "session_id", "sequence", "project", "log_domain",
    "event_type", "severity", "summary", "outcome", "privacy", "parent_event_id", "source_instance", "task_issue",
    "branch", "commit_sha", "pr_number", "workflow_run_id", "artifact_id", "environment", "evidence", "policy", "request_id",
))

SENSITIVE_KEY = re.compile(r"authorization|cookie|password|passwd|secret|token|api[_-]?key|private[_-]?key|credential", re.I)
FORBIDDEN_KEY = re.compile(r"^(analysis|reasoning|chain[_-]?of[_-]?thought|internal_reasoning)$", re.I)


def redact(value):
    if isinstance(value, str):
        value = re.sub(r"-----BEGIN [^-]*PRIVATE KEY-----.*?-----END [^-]*PRIVATE KEY-----", "<REDACTED_PRIVATE_KEY>", value, flags=re.S)
        value = re.sub(r"\b\d{8,12}:[A-Za-z0-9_-]{30,}\b", "<REDACTED_TELEGRAM_TOKEN>", value)
        value = re.sub(r"\bBearer\s+[A-Za-z0-9._~+/=-]+", "Bearer <REDACTED>", value, flags=re.I)
        value = re.sub(r"\b(?:ghp_|github_pat_|whsec_)[A-Za-z0-9_]+", "<REDACTED>", value)
        return re.sub(r"((?:api[_-]?key|token|password|passwd|secret|private[_-]?key|credential)[\"']?\s*[=:]\s*[\"']?)[^\s\"',;]+", r"\1<REDACTED>", value, flags=re.I)
    if isinstance(value, list):
        return [redact(item) for item in value]
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            if FORBIDDEN_KEY.match(key):
                raise ValueError("INTERNAL_REASONING_FORBIDDEN")
            result[key] = "<REDACTED>" if SENSITIVE_KEY.search(key) else redact(item)
        return result
    return value


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def compute_event_id(event):
    project = event.get("project") if isinstance(event, dict) else None
    if not isinstance(project, dict):
        raise ValueError("INVALID_PROJECT")
    canonical_id = "\n".join((
        str(event.get("schema", "")),
        str(event.get("source_surface", "")),
        str(project.get("repository", "")),
        str(project.get("stream", "")),
        str(event.get("session_id", "")),
        str(event.get("sequence", "")),
    ))
    return hashlib.sha256(canonical_id.encode("utf-8")).hexdigest()


def validate_event(event):
    if not isinstance(event, dict):
        raise ValueError("INVALID_EVENT_OBJECT")
    if set(event) - ALLOWED_TOP_LEVEL:
        raise ValueError("UNKNOWN_EVENT_FIELD")
    if event.get("schema") != SCHEMA:
        raise ValueError("INVALID_SCHEMA")
    event_id = event.get("event_id")
    if not isinstance(event_id, str) or not EVENT_ID.fullmatch(event_id):
        raise ValueError("INVALID_EVENT_ID")
    occurred_at = event.get("occurred_at")
    if not isinstance(occurred_at, str) or not UTC_RFC3339.fullmatch(occurred_at):
        raise ValueError("INVALID_OCCURRED_AT")
    try:
        datetime.datetime.fromisoformat(occurred_at.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError("INVALID_OCCURRED_AT") from exc
    if event.get("source_surface") not in SOURCE_SURFACES:
        raise ValueError("INVALID_SOURCE_SURFACE")
    session_id = event.get("session_id")
    if not isinstance(session_id, str) or not session_id or "\n" in session_id or "\r" in session_id:
        raise ValueError("INVALID_SESSION_ID")
    sequence = event.get("sequence")
    if isinstance(sequence, bool) or not isinstance(sequence, int) or sequence < 1:
        raise ValueError("INVALID_SEQUENCE")
    project = event.get("project")
    if not isinstance(project, dict) or set(project) != {"repository", "stream"}:
        raise ValueError("INVALID_PROJECT")
    repository = project.get("repository")
    stream = project.get("stream")
    if not isinstance(repository, str) or not REPOSITORY.fullmatch(repository):
        raise ValueError("INVALID_PROJECT_REPOSITORY")
    if not isinstance(stream, str) or not stream or "\n" in stream or "\r" in stream:
        raise ValueError("INVALID_PROJECT_STREAM")
    if event.get("log_domain") != "development":
        raise ValueError("INVALID_LOG_DOMAIN")
    if event.get("event_type") not in EVENT_TYPES:
        raise ValueError("INVALID_EVENT_TYPE")
    if event.get("severity") not in SEVERITIES:
        raise ValueError("INVALID_SEVERITY")
    summary = event.get("summary")
    if not isinstance(summary, str) or not summary:
        raise ValueError("SUMMARY_REQUIRED")
    if len(summary) > 4000:
        raise ValueError("SUMMARY_TOO_LARGE")
    if event.get("outcome") not in OUTCOMES:
        raise ValueError("INVALID_OUTCOME")
    privacy = event.get("privacy")
    if not isinstance(privacy, dict) or set(privacy) != {"redacted"} or not isinstance(privacy.get("redacted"), bool):
        raise ValueError("INVALID_PRIVACY")
    if "request_id" in event and (not isinstance(event["request_id"], str) or not re.fullmatch(r"req_[a-f0-9]{24}", event["request_id"])):
        raise ValueError("INVALID_REQUEST_ID")
    parent = event.get("parent_event_id")
    if parent is not None and (not isinstance(parent, str) or not EVENT_ID.fullmatch(parent)):
        raise ValueError("INVALID_PARENT_EVENT_ID")
    evidence = event.get("evidence")
    if evidence is not None and (not isinstance(evidence, list) or len(evidence) > 20):
        raise ValueError("INVALID_EVIDENCE")
    policy = event.get("policy")
    if policy is not None and (not isinstance(policy, dict) or set(policy) - {"kernel_version"}):
        raise ValueError("INVALID_POLICY")
    if compute_event_id(event) != event_id:
        raise ValueError("EVENT_ID_MISMATCH")
    return event


def host_receipt_event(comment_body, receipt_url):
    """Convert an already-published metadata-only owner receipt into an event.
    The caller must obtain the comment from the registered source authority.
    This function never retrieves protected output or executes a Host request.
    """
    if not isinstance(receipt_url, str) or not re.fullmatch(
        r"https://github\.com/G-ACE-inc/server-core/issues/[1-9]\d*#issuecomment-[1-9]\d*", receipt_url
    ):
        raise ValueError("INVALID_HOST_RECEIPT_URL")
    if not isinstance(comment_body, str) or len(comment_body.encode("utf-8")) > 65536:
        raise ValueError("INVALID_HOST_RECEIPT_BODY")
    match = re.fullmatch(
        r"<!-- GACE_BOUNDED_HOST_RESULT request_id=(req_[a-f0-9]{24}) -->\n"
        r"\[GACE_BOUNDED_HOST_RESULT\] request_id=\1\n(?P<header>.*?)\n\n"
        r"\x60\x60\x60json\n(?P<json>.*?)\n\x60\x60\x60\s*", comment_body, re.S
    )
    if not match:
        raise ValueError("INVALID_HOST_RECEIPT_MARKER")
    request_id = match.group(1)
    record = json.loads(match.group("json"))
    if not isinstance(record, dict) or record.get("request_id") != request_id:
        raise ValueError("HOST_RECEIPT_REQUEST_MISMATCH")
    state, exit_code = record.get("state"), record.get("exit_code")
    if state not in ("PASS", "FAIL") or type(exit_code) is not int or (state == "PASS") != (exit_code == 0):
        raise ValueError("INVALID_HOST_RECEIPT_STATE")
    headers = match.group("header").splitlines()
    for line in (
        "SERVERCORE_BOUNDED_HOST_REQUEST_ID=" + request_id,
        "SERVERCORE_BOUNDED_HOST_STATE=" + state,
        "SERVERCORE_BOUNDED_HOST_EXIT_CODE=" + str(exit_code),
    ):
        if headers.count(line) != 1:
            raise ValueError("HOST_RECEIPT_HEADER_MISMATCH")
    if any(record.get(stream) != "" for stream in ("stdout", "stderr")):
        raise ValueError("HOST_RECEIPT_NOT_METADATA_ONLY")
    summary = [
        "Observed published Host result receipt; not original Telegram history or command replay.",
        "request_id=" + request_id, "source_state=" + state, "exit_code=" + str(exit_code),
    ]
    for stream in ("stdout", "stderr"):
        has_source = stream + "_source_bytes" in record or stream + "_source_sha256" in record
        prefix = stream + ("_source" if has_source else "")
        size, digest = record.get(prefix + "_bytes"), record.get(prefix + "_sha256")
        if size is None and digest is None:
            summary.append(stream + "_evidence=UNKNOWN")
        elif type(size) is int and size >= 0 and isinstance(digest, str) and EVENT_ID.fullmatch(digest):
            summary += [prefix + "_bytes=" + str(size), prefix + "_sha256=" + digest]
        else:
            raise ValueError("INVALID_HOST_RECEIPT_STREAM_METADATA")
    event = {
        "schema": SCHEMA, "occurred_at": record.get("recorded_at"),
        "source_surface": "runtime", "session_id": "host-result-receipt:" + request_id,
        "sequence": 1, "project": {"repository": "G-ACE-inc/server-core", "stream": "default"},
        "log_domain": "development", "event_type": "FOUND",
        "severity": "info" if state == "PASS" else "error", "summary": "; ".join(summary),
        "outcome": "OBSERVED", "privacy": {"redacted": True}, "request_id": request_id,
        "environment": "host-result-receipt", "evidence": [receipt_url],
    }
    event["event_id"] = compute_event_id(event)
    return validate_event(event)


def open_outbox(path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    database = sqlite3.connect(path)
    os.chmod(path, 0o600)
    database.execute("PRAGMA journal_mode=WAL")
    database.execute("PRAGMA synchronous=FULL")
    database.execute("CREATE TABLE IF NOT EXISTS devlog_outbox (identity TEXT PRIMARY KEY, event_id TEXT NOT NULL, payload TEXT NOT NULL, gateway_accepted INTEGER NOT NULL DEFAULT 0)")
    with database:
        database.execute("BEGIN IMMEDIATE")
        columns = {row[1] for row in database.execute("PRAGMA table_info(devlog_outbox)")}
        if "gateway_receipt" not in columns:
            database.execute("ALTER TABLE devlog_outbox ADD COLUMN gateway_receipt TEXT")
    return database


def enqueue(database, event):
    clean = redact(event)
    validate_event(clean)
    identity = canonical([clean["project"], clean.get("source_instance"), clean["event_id"]])
    payload = canonical(clean)
    if len(payload.encode("utf-8")) > 900000:
        raise ValueError("DEVELOPMENT_EVENT_TOO_LARGE")
    with database:
        database.execute("INSERT OR IGNORE INTO devlog_outbox(identity,event_id,payload) VALUES(?,?,?)", (identity, clean["event_id"], payload))
        old = database.execute("SELECT payload FROM devlog_outbox WHERE identity=?", (identity,)).fetchone()[0]
        if old != payload:
            raise ValueError("EVENT_ID_CONFLICT")
    return identity


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def validate_gateway_url(url):
    parsed = urlparse(url)
    if (
        parsed.scheme not in ("http", "https")
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
        or parsed.path.rstrip("/") != "/internal/events"
    ):
        raise ValueError("INVALID_GATEWAY_URL")
    return url.rstrip("/")


def validate_source_id(source_id):
    if not isinstance(source_id, str) or not IDENTIFIER.fullmatch(source_id):
        raise ValueError("INVALID_GATEWAY_SOURCE_ID")
    return source_id


def build_gateway_request(event, source_id):
    validate_event(event)
    validate_source_id(source_id)
    return {
        "eventId": event["event_id"],
        "eventType": GATEWAY_EVENT_TYPE,
        "sourceId": source_id,
        "destinationId": GATEWAY_DESTINATION_ID,
        "time": event["occurred_at"],
        "data": event,
    }


def flush(database, url, token, source_id, limit=100, opener=None):
    url = validate_gateway_url(url)
    source_id = validate_source_id(source_id)
    if not isinstance(token, str) or not token.strip() or token.lower().startswith("bearer "):
        raise ValueError("GATEWAY_TOKEN_CONTRACT_INVALID")
    count = 0
    client = opener or urllib.request.build_opener(NoRedirect)
    rows = database.execute(
        "SELECT identity,event_id,payload FROM devlog_outbox WHERE gateway_accepted=0 ORDER BY rowid LIMIT ?",
        (limit,),
    ).fetchall()
    for identity, event_id, payload in rows:
        event = json.loads(payload)
        envelope = build_gateway_request(event, source_id)
        body = canonical(envelope).encode("utf-8")
        request = urllib.request.Request(url, data=body, method="POST", headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + token,
            "User-Agent": GATEWAY_USER_AGENT,
        })
        with client.open(request, timeout=30) as response:
            response_body = response.read(65536)
            result = json.loads(response_body)
            duplicate = result.get("duplicate")
            deliveries = result.get("deliveries")
            gateway_id = result.get("eventId")
            if (
                response.status != 202
                or result.get("ok") is not True
                or not isinstance(duplicate, bool)
                or type(deliveries) is not int
                or not isinstance(gateway_id, str)
                or not GATEWAY_UUID.fullmatch(gateway_id)
                or deliveries < 0
                or (not duplicate and deliveries < 1)
            ):
                raise RuntimeError("INVALID_GATEWAY_DURABLE_RECEIPT")
        with database:
            receipt = canonical({"event_id": event_id, "gateway_event_id": gateway_id,
                                 "source_id": source_id, "deliveries": deliveries, "duplicate": duplicate})
            database.execute("UPDATE devlog_outbox SET gateway_accepted=1,gateway_receipt=? WHERE identity=?", (receipt, identity))
        count += 1
    return count


def attach_receipt_meta(database, identity, path):
    """Retain only the validated same-event receipt in the existing private relay artifact."""
    row = database.execute(
        "SELECT event_id,gateway_receipt FROM devlog_outbox WHERE identity=? AND gateway_accepted=1",
        (identity,),
    ).fetchone()
    if not row or row[1] is None:
        raise RuntimeError("GATEWAY_RECEIPT_UNAVAILABLE")
    meta = json.loads(path.read_text(encoding="utf-8"))
    receipt = json.loads(row[1])
    if meta.get("event_id") != row[0] or receipt.get("event_id") != row[0]:
        raise RuntimeError("GATEWAY_RECEIPT_EVENT_MISMATCH")
    meta["gateway_receipt"] = receipt
    path.write_text(canonical(meta) + "\n", encoding="utf-8")


def producer_failure_line(error):
    if isinstance(error, urllib.error.HTTPError):
        return f"DEVLOG_PRODUCER=FAIL CLASS=HTTPError STATUS={error.code}"
    return f"DEVLOG_PRODUCER=FAIL CLASS={type(error).__name__}"


def run():
    try:
        main()
    except Exception as error:
        # Provider bodies and URLs may contain secrets. Report class only.
        print(producer_failure_line(error), file=sys.stderr)
        raise SystemExit(1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--outbox", type=Path, required=True)
    inputs = parser.add_mutually_exclusive_group()
    inputs.add_argument("--input", type=Path, help="canonical JSON event; omit to retry only")
    inputs.add_argument("--host-receipt", type=Path, help="metadata-only comment retrieved by authorized owner")
    parser.add_argument("--host-receipt-url", help="original server-core result comment URL")
    parser.add_argument("--enqueue-only", action="store_true")
    parser.add_argument("--receipt-meta", type=Path, help="existing private relay metadata file for this input")
    args = parser.parse_args()
    if bool(args.host_receipt) != bool(args.host_receipt_url):
        parser.error("--host-receipt and --host-receipt-url are required together")
    if args.receipt_meta and (not (args.input or args.host_receipt) or args.enqueue_only):
        parser.error("--receipt-meta requires a flushed input event")
    database = open_outbox(args.outbox)
    try:
        identity = None
        if args.input:
            identity = enqueue(database, json.loads(args.input.read_text(encoding="utf-8")))
        if args.host_receipt:
            identity = enqueue(database, host_receipt_event(args.host_receipt.read_text(encoding="utf-8"), args.host_receipt_url))
        if not args.enqueue_only:
            count = flush(
                database,
                os.environ["DEVLOG_GATEWAY_URL"],
                os.environ["DEVLOG_GATEWAY_TOKEN"],
                os.environ["DEVLOG_GATEWAY_SOURCE_ID"],
            )
            if args.receipt_meta:
                attach_receipt_meta(database, identity, args.receipt_meta)
            print(f"GATEWAY_DURABLE_ACCEPTED={count}")
    finally:
        database.close()


if __name__ == "__main__":
    run()
