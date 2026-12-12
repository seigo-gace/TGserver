"""Contract regressions for the reusable Canonical Development Event producer."""
import hashlib
import io
import json
import os
import pathlib
import sys
import tempfile
import unittest
import urllib.error
from unittest.mock import patch

import devlog_producer as p


def event(**changes):
    value = {
        "schema": p.SCHEMA,
        "occurred_at": "2026-10-07T11:30:00Z",
        "source_surface": "github_actions",
        "session_id": "session-001",
        "sequence": 1,
        "project": {"repository": "seigo-gace/TGserver", "stream": "default"},
        "log_domain": "development",
        "event_type": "TEST_RESULT",
        "severity": "info",
        "summary": "bounded producer test",
        "outcome": "PASS",
        "privacy": {"redacted": True},
    }
    value.update(changes)
    value["event_id"] = p.compute_event_id(value)
    return value


class FakeResponse:
    def __init__(self, payload, status=202):
        self.status = status
        self.payload = payload

    def read(self, _limit):
        return json.dumps(self.payload).encode("utf-8")

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


class FakeOpener:
    def __init__(self, response):
        self.response = response
        self.request = None
        self.timeout = None

    def open(self, request, timeout):
        self.request = request
        self.timeout = timeout
        return self.response


class ProducerTests(unittest.TestCase):
    def test_canonical_validation_and_event_id(self):
        value = event()
        self.assertEqual(len(value["event_id"]), 64)
        self.assertEqual(p.validate_event(value), value)

        invalid = dict(value)
        invalid["event_id"] = "a" * 64
        with self.assertRaisesRegex(ValueError, "EVENT_ID_MISMATCH"):
            p.validate_event(invalid)

        with self.assertRaisesRegex(ValueError, "UNKNOWN_EVENT_FIELD"):
            p.validate_event({**value, "project_id": "P001"})

        with self.assertRaisesRegex(ValueError, "INVALID_PROJECT"):
            p.validate_event({**value, "project": {**value["project"], "project_id": "P001"}})

    def test_request_identity_survives_gateway_envelope(self):
        request_id = "req_" + "a" * 24
        value = event(request_id=request_id)
        self.assertEqual(p.build_gateway_request(p.redact(value), "test-source")["data"]["request_id"], request_id)
        with self.assertRaisesRegex(ValueError, "INVALID_REQUEST_ID"):
            p.validate_event(event(request_id="invalid"))

    def test_host_result_receipt_conversion_and_idempotent_outbox(self):
        # Metadata from the two real T22 source receipts; stdout/stderr remain empty.
        records = [
            ("req_83c26a47e27b31655d5460f9", "2026-12-10T10:41:14Z", 104,
             "800389cd532a876d399ce45db673e585d4bef27d430e87c681fffce3e4dc2e6b", "7583275944"),
            ("req_007204837e87dece01d880ed", "2026-12-10T19:06:45Z", 356,
             "18916f2fa153a96faf5cbb8403c2f5783efbc69e858cb75def831c22317ec4a2", "7597277784"),
        ]
        def comment(record):
            req = record["request_id"]
            return "\n".join([
                f"<!-- GACE_BOUNDED_HOST_RESULT request_id={req} -->",
                f"[GACE_BOUNDED_HOST_RESULT] request_id={req}",
                f"SERVERCORE_BOUNDED_HOST_REQUEST_ID={req}",
                "SERVERCORE_BOUNDED_HOST_COMMAND=host.command",
                f"SERVERCORE_BOUNDED_HOST_STATE={record['state']}",
                f"SERVERCORE_BOUNDED_HOST_EXIT_CODE={record['exit_code']}",
                "", chr(96)*3+"json", json.dumps(record), chr(96)*3])
        with tempfile.TemporaryDirectory() as tmp:
            db = p.open_outbox(pathlib.Path(tmp) / "outbox.sqlite")
            try:
                event_ids = []
                for req, recorded, size, digest, cid in records:
                    record = {"request_id": req, "recorded_at": recorded, "state": "PASS", "exit_code": 0,
                              "stdout": "", "stderr": "", "stdout_source_bytes": size, "stdout_source_sha256": digest,
                              "stderr_bytes": 0, "stderr_sha256": hashlib.sha256(b"").hexdigest(),
                              "ignored": "NEVER_COPY_EXTRA_SOURCE_FIELDS"}
                    url = "https://github.com/G-ACE-inc/server-core/issues/446#issuecomment-"+cid
                    converted = p.host_receipt_event(comment(record), url)
                    self.assertEqual(converted["request_id"], req)
                    self.assertEqual(converted["occurred_at"], recorded)
                    self.assertEqual(converted["outcome"], "OBSERVED")
                    self.assertIn(digest, converted["summary"])
                    self.assertEqual(converted["evidence"], [url])
                    self.assertNotIn("NEVER_COPY_EXTRA_SOURCE_FIELDS", json.dumps(converted))
                    self.assertEqual(p.enqueue(db, converted), p.enqueue(db, p.host_receipt_event(comment(record), url)))
                    event_ids.append(converted["event_id"])
                    with self.assertRaisesRegex(ValueError, "HOST_RECEIPT_NOT_METADATA_ONLY"):
                        p.host_receipt_event(comment({**record,"stdout":"protected text"}), url)
                    with self.assertRaisesRegex(ValueError, "INVALID_HOST_RECEIPT_URL"):
                        p.host_receipt_event(comment(record), "https://github.com/other/repo/issues/1#issuecomment-1")
                    with self.assertRaisesRegex(ValueError, "HOST_RECEIPT_REQUEST_MISMATCH"):
                        p.host_receipt_event(comment(record).replace('"request_id": "'+req+'"', '"request_id": "req_'+'f'*24+'"'), url)
                self.assertEqual(len(set(event_ids)), 2)
                self.assertEqual(db.execute("SELECT count(*) FROM devlog_outbox").fetchone()[0],2)
            finally:
                db.close()

    def test_redaction_happens_before_durable_outbox(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = p.open_outbox(pathlib.Path(tmp) / "outbox.sqlite")
            try:
                value = event(summary="Bearer hidden-token", evidence=[{"token": "hidden"}])
                identity = p.enqueue(db, value)
                stored = db.execute(
                    "SELECT payload,gateway_accepted FROM devlog_outbox WHERE identity=?",
                    (identity,),
                ).fetchone()
                self.assertEqual(stored[1], 0)
                self.assertNotIn("hidden-token", stored[0])
                self.assertNotIn('"hidden"', stored[0])
                clean = json.loads(stored[0])
                self.assertEqual(clean["summary"], "Bearer <REDACTED>")
                self.assertEqual(clean["evidence"][0]["token"], "<REDACTED>")
            finally:
                db.close()

    def test_gateway_envelope_is_bounded_and_product_neutral(self):
        value = event()
        envelope = p.build_gateway_request(value, "gace-devlog-relay")
        self.assertEqual(envelope, {
            "eventId": value["event_id"],
            "eventType": p.SCHEMA,
            "sourceId": "gace-devlog-relay",
            "destinationId": "tgserver-development-events",
            "time": value["occurred_at"],
            "data": value,
        })
        with self.assertRaisesRegex(ValueError, "INVALID_GATEWAY_SOURCE_ID"):
            p.build_gateway_request(value, "bad source id")

    def test_flush_uses_internal_api_bearer_user_agent_and_marks_durable_accept(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = p.open_outbox(pathlib.Path(tmp) / "outbox.sqlite")
            try:
                value = event()
                identity = p.enqueue(db, value)
                opener = FakeOpener(FakeResponse({
                    "ok": True,
                    "duplicate": False,
                    "eventId": "11111111-2222-4333-8444-555555555555",
                    "deliveries": 1,
                    "enqueueMode": "deferred+outbox",
                }))
                count = p.flush(
                    db,
                    "https://gateway.example.test/internal/events",
                    "internal-api-token",
                    "gace-devlog-relay",
                    opener=opener,
                )
                self.assertEqual(count, 1)
                self.assertEqual(opener.timeout, 30)
                self.assertEqual(opener.request.full_url, "https://gateway.example.test/internal/events")
                headers = {k.lower(): v for k, v in opener.request.header_items()}
                self.assertEqual(headers["authorization"], "Bearer internal-api-token")
                self.assertEqual(headers["user-agent"], p.GATEWAY_USER_AGENT)
                sent = json.loads(opener.request.data)
                self.assertEqual(sent["eventId"], value["event_id"])
                self.assertEqual(sent["destinationId"], "tgserver-development-events")
                self.assertEqual(sent["data"], value)
                accepted = db.execute(
                    "SELECT gateway_accepted FROM devlog_outbox WHERE identity=?",
                    (identity,),
                ).fetchone()[0]
                self.assertEqual(accepted, 1)
            finally:
                db.close()

    def test_duplicate_receipt_is_durable_and_invalid_receipt_retains_queue(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "outbox.sqlite"
            db = p.open_outbox(path)
            try:
                value = event()
                identity = p.enqueue(db, value)
                duplicate = FakeOpener(FakeResponse({
                    "ok": True, "duplicate": True, "eventId": "11111111-2222-4333-8444-555555555555", "deliveries": 0
                }))
                self.assertEqual(
                    p.flush(db, "https://gateway.example.test/internal/events", "token", "gace-devlog-relay", opener=duplicate),
                    1,
                )
                self.assertEqual(
                    db.execute("SELECT gateway_accepted FROM devlog_outbox WHERE identity=?", (identity,)).fetchone()[0],
                    1,
                )

                value2 = event(sequence=2)
                identity2 = p.enqueue(db, value2)
                invalid = FakeOpener(FakeResponse({
                    "ok": True, "duplicate": False, "eventId": "bad", "deliveries": 0
                }))
                with self.assertRaisesRegex(RuntimeError, "INVALID_GATEWAY_DURABLE_RECEIPT"):
                    p.flush(db, "https://gateway.example.test/internal/events", "token", "gace-devlog-relay", opener=invalid)
                self.assertEqual(
                    db.execute("SELECT gateway_accepted FROM devlog_outbox WHERE identity=?", (identity2,)).fetchone()[0],
                    0,
                )
            finally:
                db.close()

    def test_exact_gateway_uuid_retained_and_attached_without_resending(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "outbox.sqlite"
            db = p.open_outbox(path)
            try:
                value = event()
                identity = p.enqueue(db, value)
                uuid = "11111111-2222-4333-8444-555555555555"
                opener = FakeOpener(FakeResponse({"ok": True, "duplicate": False,
                                                   "eventId": uuid, "deliveries": 1}))
                self.assertEqual(p.flush(db, "https://gateway.example.test/internal/events",
                                         "token", "gace-devlog-relay", opener=opener), 1)
                meta = pathlib.Path(tmp) / "meta.json"
                meta.write_text(json.dumps({"event_id": value["event_id"]}))
                p.attach_receipt_meta(db, identity, meta)
                self.assertEqual(json.loads(meta.read_text())["gateway_receipt"], {
                    "event_id": value["event_id"], "gateway_event_id": uuid,
                    "source_id": "gace-devlog-relay", "deliveries": 1, "duplicate": False})
                self.assertEqual(p.flush(db, "https://gateway.example.test/internal/events",
                                         "token", "gace-devlog-relay", opener=FakeOpener(None)), 0)
                meta.write_text(json.dumps({"event_id": "f" * 64}))
                with self.assertRaisesRegex(RuntimeError, "EVENT_MISMATCH"):
                    p.attach_receipt_meta(db, identity, meta)
            finally:
                db.close()

    def test_existing_accepted_row_without_uuid_is_not_replayed(self):
        import sqlite3
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "old.sqlite"
            with sqlite3.connect(path) as old:
                old.execute("CREATE TABLE devlog_outbox (identity TEXT PRIMARY KEY, event_id TEXT NOT NULL, payload TEXT NOT NULL, gateway_accepted INTEGER NOT NULL DEFAULT 0)")
                old.execute("INSERT INTO devlog_outbox VALUES(?,?,?,1)", ("old", "a"*64, "{}"))
            db = p.open_outbox(path)
            try:
                self.assertEqual(p.flush(db, "https://gateway.example.test/internal/events",
                                         "token", "gace-devlog-relay", opener=FakeOpener(None)), 0)
                with self.assertRaisesRegex(RuntimeError, "RECEIPT_UNAVAILABLE"):
                    p.attach_receipt_meta(db, "old", pathlib.Path(tmp)/"meta.json")
            finally:
                db.close()

    def test_gateway_url_and_token_are_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = p.open_outbox(pathlib.Path(tmp) / "outbox.sqlite")
            try:
                p.enqueue(db, event())
                for url in (
                    "https://gateway.example.test/ingress/generic-hmac",
                    "https://gateway.example.test/internal/events?target=x",
                    "file:///tmp/events",
                ):
                    with self.subTest(url=url):
                        with self.assertRaisesRegex(ValueError, "INVALID_GATEWAY_URL"):
                            p.flush(db, url, "token", "gace-devlog-relay", opener=FakeOpener(None))
                with self.assertRaisesRegex(ValueError, "GATEWAY_TOKEN_CONTRACT_INVALID"):
                    p.flush(
                        db,
                        "https://gateway.example.test/internal/events",
                        "Bearer nested-token",
                        "gace-devlog-relay",
                        opener=FakeOpener(None),
                    )
            finally:
                db.close()

    def test_producer_failure_line_http_error_includes_status_only(self):
        http_error = urllib.error.HTTPError(
            url="https://secret-host.example.test/internal/events",
            code=403,
            msg="forbidden body must not leak",
            hdrs=None,
            fp=None,
        )
        line = p.producer_failure_line(http_error)
        self.assertEqual(line, "DEVLOG_PRODUCER=FAIL CLASS=HTTPError STATUS=403")
        self.assertNotIn("secret-host", line)
        self.assertNotIn("forbidden", line)

    def test_producer_failure_line_non_http_is_class_only(self):
        line = p.producer_failure_line(RuntimeError("detail"))
        self.assertEqual(line, "DEVLOG_PRODUCER=FAIL CLASS=RuntimeError")
        self.assertNotIn("STATUS=", line)

    def test_main_http_error_reports_status_without_secret_leak(self):
        with tempfile.TemporaryDirectory() as tmp:
            outbox = pathlib.Path(tmp) / "outbox.sqlite"
            db = p.open_outbox(outbox)
            try:
                p.enqueue(db, event())
            finally:
                db.close()
            http_error = urllib.error.HTTPError(
                url="https://secret-host.example.test/internal/events",
                code=401,
                msg="unauthorized",
                hdrs=None,
                fp=None,
            )
            stderr = io.StringIO()
            argv = ["devlog_producer.py", "--outbox", str(outbox)]
            env = {
                "DEVLOG_GATEWAY_URL": "https://gateway.example.test/internal/events",
                "DEVLOG_GATEWAY_TOKEN": "must-not-appear-in-output",
                "DEVLOG_GATEWAY_SOURCE_ID": "gace-devlog-relay",
            }
            with patch.dict(os.environ, env, clear=False), patch.object(sys, "argv", argv), patch.object(
                p, "flush", side_effect=http_error
            ), patch("sys.stderr", stderr):
                with self.assertRaises(SystemExit) as raised:
                    p.run()
                self.assertEqual(raised.exception.code, 1)
            line = stderr.getvalue().strip()
            self.assertEqual(line, "DEVLOG_PRODUCER=FAIL CLASS=HTTPError STATUS=401")
            self.assertNotIn("must-not-appear", line)
            self.assertNotIn("secret-host", line)
            self.assertNotIn("unauthorized", line)

    def test_main_non_http_error_keeps_class_only_output(self):
        stderr = io.StringIO()
        argv = ["devlog_producer.py", "--outbox", "/tmp/unused-outbox.sqlite"]
        with patch.object(sys, "argv", argv), patch.object(
            p, "open_outbox", side_effect=ValueError("INVALID_GATEWAY_URL")
        ), patch("sys.stderr", stderr):
            with self.assertRaises(SystemExit) as raised:
                p.run()
            self.assertEqual(raised.exception.code, 1)
        line = stderr.getvalue().strip()
        self.assertEqual(line, "DEVLOG_PRODUCER=FAIL CLASS=ValueError")
        self.assertNotIn("STATUS=", line)

    def test_main_success_path_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            outbox = pathlib.Path(tmp) / "outbox.sqlite"
            db = p.open_outbox(outbox)
            try:
                p.enqueue(db, event())
            finally:
                db.close()
            argv = ["devlog_producer.py", "--outbox", str(outbox)]
            env = {
                "DEVLOG_GATEWAY_URL": "https://gateway.example.test/internal/events",
                "DEVLOG_GATEWAY_TOKEN": "internal-api-token",
                "DEVLOG_GATEWAY_SOURCE_ID": "gace-devlog-relay",
            }
            stdout = io.StringIO()
            with patch.dict(os.environ, env, clear=False), patch.object(sys, "argv", argv), patch.object(
                p, "flush", return_value=1
            ), patch("sys.stdout", stdout):
                p.main()
            self.assertEqual(stdout.getvalue().strip(), "GATEWAY_DURABLE_ACCEPTED=1")


if __name__ == "__main__":
    unittest.main()
