"""Contract regressions for the reusable Canonical Development Event producer."""
import hashlib
import json
import pathlib
import tempfile
import unittest
from unittest.mock import Mock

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
                    "eventId": "gateway-event-id",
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
                    "ok": True, "duplicate": True, "eventId": "existing", "deliveries": 0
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


if __name__ == "__main__":
    unittest.main()
