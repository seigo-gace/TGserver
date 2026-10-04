#!/usr/bin/env python3
import hashlib
import json
import os
import re
import shutil
import sqlite3
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Iterator


CODEX_ROOT = Path(os.getenv("CODEX_ROOT", "/sources/codex"))
INBOX_ROOT = Path(os.getenv("INBOX_ROOT", "/sources/inbox"))
STATE_DIR = Path(os.getenv("STATE_DIR", "/state"))
BACKUP_ROOT = Path(os.getenv("BACKUP_ROOT", "/backups"))
TGS_URL = os.getenv("TGS_URL", "http://127.0.0.1:3000").rstrip("/")
PROJECT_ID = os.getenv("TGS_CONVERSATION_PROJECT_ID", "P002")
POLL_SECONDS = float(os.getenv("POLL_SECONDS", "5"))
MAX_BATCH_RECORDS = int(os.getenv("MAX_BATCH_RECORDS", "100"))
MAX_BATCH_BYTES = int(os.getenv("MAX_BATCH_BYTES", "3500000"))
MAX_MESSAGE_CHARS = int(os.getenv("MAX_MESSAGE_CHARS", "250000"))


SECRET_PATTERNS = (
    (re.compile(r"\b\d{8,12}:[A-Za-z0-9_-]{30,}\b"), "<REDACTED_TELEGRAM_TOKEN>"),
    (re.compile(r"(?i)(authorization\s*:\s*bearer\s+)[^\s\"']+"), r"\1<REDACTED>"),
    (
        re.compile(
            r"(?i)((?:api[_-]?key|token|password|secret|private[_-]?key|"
            r"TELEGRAM_BOT_TOKEN|MEILI_MASTER_KEY)\s*[=:]\s*)[^\s\"']+"
        ),
        r"\1<REDACTED>",
    ),
    (
        re.compile(
            r"-----BEGIN [^-]*PRIVATE KEY-----.*?-----END [^-]*PRIVATE KEY-----",
            re.DOTALL,
        ),
        "<REDACTED_PRIVATE_KEY>",
    ),
)


def redact_text(value: str) -> str:
    for pattern, replacement in SECRET_PATTERNS:
        value = pattern.sub(replacement, value)
    return value


def redact(value: Any) -> Any:
    if isinstance(value, str):
        return redact_text(value)
    if isinstance(value, list):
        return [redact(item) for item in value]
    if isinstance(value, dict):
        return {key: redact(item) for key, item in value.items()}
    return value


def text_from_content(content: Any) -> str:
    if not isinstance(content, list):
        return ""
    parts: list[str] = []
    for item in content:
        if not isinstance(item, dict):
            continue
        for key in ("text", "input_text", "output_text"):
            value = item.get(key)
            if isinstance(value, str):
                parts.append(value)
                break
    return "\n".join(parts)


def session_metadata(path: Path) -> dict[str, Any]:
    metadata: dict[str, Any] = {}
    try:
        with path.open("r", encoding="utf-8") as handle:
            for line in handle:
                try:
                    event = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if event.get("type") == "session_meta" and isinstance(event.get("payload"), dict):
                    metadata = event["payload"]
    except OSError:
        return {}
    return metadata


def codex_events() -> Iterator[tuple[str, dict[str, Any], str]]:
    if not CODEX_ROOT.exists():
        return
    for path in sorted(CODEX_ROOT.rglob("*.jsonl")):
        metadata = session_metadata(path)
        session_id = str(metadata.get("session_id") or metadata.get("id") or path.stem)
        source = str(metadata.get("source") or "codex")
        originator = str(metadata.get("originator") or "codex")
        try:
            relative = path.relative_to(CODEX_ROOT).as_posix()
            with path.open("r", encoding="utf-8") as handle:
                for line_number, line in enumerate(handle, start=1):
                    try:
                        event = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if event.get("type") != "response_item":
                        continue
                    payload = event.get("payload")
                    if not isinstance(payload, dict) or payload.get("type") != "message":
                        continue
                    role = payload.get("role")
                    if role not in ("user", "assistant"):
                        continue
                    text = text_from_content(payload.get("content"))
                    if not text:
                        continue
                    event_id = hashlib.sha256(
                        f"codex:{relative}:{line_number}:{line}".encode("utf-8")
                    ).hexdigest()
                    timestamp = str(event.get("timestamp") or metadata.get("timestamp") or "")
                    envelope = {
                        "schema": "conversation.raw.v1",
                        "source": source,
                        "originator": originator,
                        "session_id": session_id,
                        "event_id": event_id,
                        "role": role,
                        "timestamp": timestamp,
                        "cwd": metadata.get("cwd"),
                        "text": text,
                        "raw_event": event,
                    }
                    yield event_id, redact(envelope), timestamp
        except OSError:
            continue


def inbox_events() -> Iterator[tuple[str, dict[str, Any], str]]:
    if not INBOX_ROOT.exists():
        return
    for path in sorted(INBOX_ROOT.rglob("*.jsonl")):
        if "client-snapshots" in path.parts:
            continue
        try:
            relative = path.relative_to(INBOX_ROOT).as_posix()
            with path.open("r", encoding="utf-8") as handle:
                for line_number, line in enumerate(handle, start=1):
                    try:
                        event = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(event, dict):
                        continue
                    text = event.get("text") or event.get("content")
                    if not isinstance(text, str) or not text:
                        continue
                    event_id = str(event.get("event_id") or hashlib.sha256(
                        f"inbox:{relative}:{line_number}:{line}".encode("utf-8")
                    ).hexdigest())
                    timestamp = str(event.get("timestamp") or "")
                    envelope = {
                        "schema": "conversation.raw.v1",
                        "source": event.get("source") or "client",
                        "originator": event.get("originator") or "client",
                        "session_id": event.get("session_id") or path.stem,
                        "event_id": event_id,
                        "role": event.get("role") or "unknown",
                        "timestamp": timestamp,
                        "text": text,
                        "raw_event": event,
                    }
                    yield event_id, redact(envelope), timestamp
        except OSError:
            continue


def collect_strings(value: Any) -> list[str]:
    strings: list[str] = []
    if isinstance(value, str):
        strings.append(value)
    elif isinstance(value, list):
        for item in value:
            strings.extend(collect_strings(item))
    elif isinstance(value, dict):
        for item in value.values():
            strings.extend(collect_strings(item))
    return strings


def parse_manifest(path: Path) -> dict[str, Any] | None:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return value if isinstance(value, dict) else None


def snapshot_file_events(
    directory: Path, manifest: dict[str, Any], manifest_path: Path,
) -> Iterator[tuple[str, dict[str, Any], str]]:
    source = str(manifest.get("source") or "client")
    originator = str(manifest.get("app_name") or "client")
    captured_at = str(manifest.get("captured_at") or "")
    device_id = str(manifest.get("device_id") or "unknown-device")
    digest = str(manifest.get("digest") or directory.name)
    for file_name in manifest.get("files", []):
        if not isinstance(file_name, str):
            continue
        path = directory / file_name
        try:
            raw = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue

        codex_lines = 0
        if path.suffix == ".jsonl":
            for line_number, line in enumerate(raw.splitlines(), start=1):
                try:
                    event = json.loads(line)
                except json.JSONDecodeError:
                    continue
                payload = event.get("payload") if isinstance(event, dict) else None
                if (
                    not isinstance(payload, dict)
                    or event.get("type") != "response_item"
                    or payload.get("type") != "message"
                    or payload.get("role") not in ("user", "assistant")
                ):
                    continue
                text = text_from_content(payload.get("content"))
                if not text:
                    continue
                codex_lines += 1
                event_id = hashlib.sha256(
                    f"snapshot:{digest}:{file_name}:{line_number}:{line}".encode("utf-8")
                ).hexdigest()
                timestamp = str(event.get("timestamp") or captured_at)
                envelope = {
                    "schema": "conversation.raw.v1",
                    "source": source,
                    "originator": originator,
                    "session_id": manifest.get("relative_path") or path.stem,
                    "event_id": event_id,
                    "role": payload.get("role"),
                    "timestamp": timestamp,
                    "device_id": device_id,
                    "text": text,
                    "raw_event": event,
                }
                yield event_id, redact(envelope), timestamp
        if codex_lines:
            continue

        try:
            parsed = json.loads(raw)
            text = "\n".join(collect_strings(parsed))
            raw_event: Any = parsed
        except json.JSONDecodeError:
            text = raw
            raw_event = raw
        if not text:
            continue
        event_id = hashlib.sha256(
            f"snapshot:{digest}:{file_name}:{raw}".encode("utf-8")
        ).hexdigest()
        envelope = {
            "schema": "conversation.raw.v1",
            "source": source,
            "originator": originator,
            "session_id": manifest.get("relative_path") or path.stem,
            "event_id": event_id,
            "role": "snapshot",
            "timestamp": captured_at,
            "device_id": device_id,
            "text": text,
            "raw_event": raw_event,
        }
        yield event_id, redact(envelope), captured_at


def sqlite_rows(database: sqlite3.Connection, table: str) -> Iterator[tuple[str, Any]]:
    columns = [row[1] for row in database.execute(f'PRAGMA table_info("{table}")')]
    key_column = next((name for name in columns if name.lower() in ("key", "id")), None)
    value_column = next((name for name in columns if name.lower() in ("value", "data")), None)
    if not key_column or not value_column:
        return
    query = f'SELECT "{key_column}", "{value_column}" FROM "{table}"'
    yield from database.execute(query)


def looks_like_conversation(key: str, value: str) -> bool:
    needles = (
        "chat", "conversation", "composer", "aichat", "copilot",
        "prompt", "message", "bubble", "assistant", "agent",
    )
    lowered_key = key.lower()
    if any(needle in lowered_key for needle in needles):
        return True
    sample = value[:50000].lower()
    return any(f'"{needle}' in sample for needle in needles)


def snapshot_sqlite_events(
    directory: Path, manifest: dict[str, Any], manifest_path: Path,
) -> Iterator[tuple[str, dict[str, Any], str]]:
    files = [item for item in manifest.get("files", []) if isinstance(item, str)]
    database_name = next(
        (item for item in files if item.endswith(".vscdb") and not item.endswith(".backup")),
        None,
    )
    if database_name is None:
        return
    database_path = directory / database_name
    try:
        database = sqlite3.connect(f"file:{database_path}?mode=ro", uri=True)
        tables = [
            row[0] for row in database.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            )
        ]
    except sqlite3.Error as error:
        print(f"[collector] sqlite open failed for {database_path}: {error}", flush=True)
        return

    source = str(manifest.get("source") or "client")
    originator = str(manifest.get("app_name") or "client")
    captured_at = str(manifest.get("captured_at") or "")
    device_id = str(manifest.get("device_id") or "unknown-device")
    digest = str(manifest.get("digest") or directory.name)
    try:
        for table in tables:
            try:
                rows = sqlite_rows(database, table)
                for key_value, raw_value in rows:
                    key = str(key_value)
                    if isinstance(raw_value, bytes):
                        value = raw_value.decode("utf-8", errors="replace")
                    else:
                        value = str(raw_value)
                    if not looks_like_conversation(key, value):
                        continue
                    try:
                        parsed: Any = json.loads(value)
                        text = "\n".join(collect_strings(parsed))
                    except json.JSONDecodeError:
                        parsed = value
                        text = value
                    if not text:
                        continue
                    event_id = hashlib.sha256(
                        f"sqlite:{digest}:{table}:{key}:{value}".encode("utf-8")
                    ).hexdigest()
                    envelope = {
                        "schema": "conversation.raw.v1",
                        "source": source,
                        "originator": originator,
                        "session_id": manifest.get("relative_path") or digest,
                        "event_id": event_id,
                        "role": "snapshot",
                        "timestamp": captured_at,
                        "device_id": device_id,
                        "text": text,
                        "raw_event": {
                            "table": table,
                            "key": key,
                            "value": parsed,
                            "manifest": manifest,
                        },
                    }
                    yield event_id, redact(envelope), captured_at
            except sqlite3.Error:
                continue
    finally:
        database.close()


def snapshot_events() -> Iterator[tuple[str, dict[str, Any], str]]:
    if not INBOX_ROOT.exists():
        return
    for manifest_path in sorted(INBOX_ROOT.rglob("*.manifest.json")):
        manifest = parse_manifest(manifest_path)
        if manifest is None or manifest.get("schema") != "ide.conversation.snapshot.v1":
            continue
        if manifest.get("kind") == "sqlite":
            yield from snapshot_sqlite_events(manifest_path.parent, manifest, manifest_path)
        elif manifest.get("kind") == "file":
            yield from snapshot_file_events(manifest_path.parent, manifest, manifest_path)


def backup_sources() -> None:
    for source_name, root in (("codex", CODEX_ROOT), ("inbox", INBOX_ROOT)):
        if not root.exists():
            continue
        for source in root.rglob("*"):
            if not source.is_file():
                continue
            try:
                relative = source.relative_to(root)
                destination = BACKUP_ROOT / source_name / relative
                source_stat = source.stat()
                if destination.exists():
                    destination_stat = destination.stat()
                    if (
                        destination_stat.st_size == source_stat.st_size
                        and destination_stat.st_mtime_ns >= source_stat.st_mtime_ns
                    ):
                        continue
                destination.parent.mkdir(parents=True, exist_ok=True)
                temporary = destination.with_suffix(destination.suffix + ".tmp")
                shutil.copyfile(source, temporary)
                os.chmod(temporary, 0o600)
                os.replace(temporary, destination)
            except OSError as error:
                print(f"[collector] backup failed for {source}: {error}", flush=True)


def open_database() -> sqlite3.Connection:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    database = sqlite3.connect(STATE_DIR / "collector.db")
    database.execute("PRAGMA journal_mode=WAL")
    database.execute(
        "CREATE TABLE IF NOT EXISTS delivered ("
        "event_id TEXT PRIMARY KEY, delivered_at TEXT NOT NULL)"
    )
    database.commit()
    return database


def is_delivered(database: sqlite3.Connection, event_id: str) -> bool:
    row = database.execute(
        "SELECT 1 FROM delivered WHERE event_id = ?", (event_id,)
    ).fetchone()
    return row is not None


def split_envelope(envelope: dict[str, Any]) -> list[str]:
    serialized = json.dumps(envelope, ensure_ascii=False, separators=(",", ":"))
    if len(serialized) <= MAX_MESSAGE_CHARS:
        return [serialized]
    fragments = [
        serialized[index:index + MAX_MESSAGE_CHARS]
        for index in range(0, len(serialized), MAX_MESSAGE_CHARS)
    ]
    event_id = str(envelope["event_id"])
    return [
        json.dumps(
            {
                "schema": "conversation.raw.fragment.v1",
                "event_id": event_id,
                "part": index + 1,
                "total": len(fragments),
                "raw_json_fragment": fragment,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        )
        for index, fragment in enumerate(fragments)
    ]


def pending_events(database: sqlite3.Connection) -> list[tuple[str, list[dict[str, Any]]]]:
    pending: list[tuple[str, list[dict[str, Any]]]] = []
    payload_bytes = 0
    for event_id, envelope, timestamp in (
        *codex_events(), *inbox_events(), *snapshot_events(),
    ):
        if is_delivered(database, event_id):
            continue
        logs = [
            {
                "project_id": PROJECT_ID,
                "severity": "info",
                "message": message,
                **({"timestamp": timestamp} if timestamp else {}),
            }
            for message in split_envelope(envelope)
        ]
        event_bytes = len(json.dumps(logs, ensure_ascii=False).encode("utf-8"))
        if pending and (
            sum(len(items) for _, items in pending) + len(logs) > MAX_BATCH_RECORDS
            or payload_bytes + event_bytes > MAX_BATCH_BYTES
        ):
            break
        pending.append((event_id, logs))
        payload_bytes += event_bytes
    return pending


def deliver(database: sqlite3.Connection, pending: list[tuple[str, list[dict[str, Any]]]]) -> int:
    logs = [log for _, event_logs in pending for log in event_logs]
    request = urllib.request.Request(
        f"{TGS_URL}/ingest/bulk",
        data=json.dumps({"logs": logs}, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=600) as response:
        body = json.loads(response.read().decode("utf-8"))
    results = body.get("results")
    if not isinstance(results, list) or len(results) != len(logs):
        raise RuntimeError("TGserver returned an invalid bulk response")

    delivered = 0
    offset = 0
    for event_id, event_logs in pending:
        event_results = results[offset:offset + len(event_logs)]
        offset += len(event_logs)
        if all(result.get("status") in ("accepted", "duplicate") for result in event_results):
            database.execute(
                "INSERT OR IGNORE INTO delivered(event_id, delivered_at) "
                "VALUES (?, datetime('now'))",
                (event_id,),
            )
            delivered += 1
    database.commit()
    return delivered


def run() -> None:
    database = open_database()
    from server_log_forwarder import from_environment
    server_logs = from_environment(STATE_DIR, TGS_URL)
    print("[collector] conversation collector started", flush=True)
    while True:
        if server_logs is not None:
            try:
                server_logs.tick()
            except (OSError, RuntimeError, ValueError, urllib.error.URLError) as error:
                print(f"[collector] server log retry retained: {type(error).__name__}", flush=True)
        try:
            backup_sources()
            pending = pending_events(database)
            if pending:
                count = deliver(database, pending)
                print(f"[collector] delivered {count} conversation events", flush=True)
        except (OSError, RuntimeError, urllib.error.URLError, json.JSONDecodeError) as error:
            print(f"[collector] retrying after error: {error}", flush=True)
        time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    run()
