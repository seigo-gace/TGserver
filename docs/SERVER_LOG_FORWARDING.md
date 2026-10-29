# ZERO operational log forwarding

## One implementation and one outbox owner

The existing Compose conversation collector owns continuous system-log capture.
`collector/server_log_forwarder.py` is the **single implementation** for capture,
receipt confirmation, bounded submission and status. The finite operator command
`scripts/server-log-backfill.py` calls the same engine for **one cycle**, optionally
capture-only. It no longer has a separate Docker/HTTP loop or unlimited drain.
A process lock on the resolved SQLite path rejects a second writer before any
schema/cursor/queue mutation. This is ownership contention, not missing server
permission: inspect the existing collector instead of starting another sender.

Source tree/ownership: `README_ZERO.md`, `docs/STRUCTURE.md`, Current #50.
Operational Topic and new-Project authority: `TGSERVER_ZERO_OPERATIONS.md`.
Dated Source/deployment evidence and superseded behavior: Current #50 and
`WORK_REPORT.md`. This document describes the current contract, not live health.

## Registration and production residency

- `collector/server-log-projects.json` explicitly maps verified production
  container names to existing Projects. Unknown/test/staging/personal/conversation
  sources are not automatically enrolled. A Project with no container needs no
  invented system source. P014 is the Gateway KB lane.
- The existing `ai-core-model-gate` mapping replaces retired `ai-llama-router`;
  historical queued records/cursors remain. Bracket-prefix interpretation is
  retained only for verified legacy router events; other text uses info fallback.
- Registry existence is checked before opening/mutating an outbox. The onboarding
  audit validates **all** Repo/stream mappings, not only the requested Project.
- Activate through the existing Compose collector, approved immutable Source,
  existing state/inbox/backup mounts and `docker-compose.server-logs.yml` contract.
  Exact image, source mount and the complete effective Compose file list belong
  in Current #50/private deployment evidence. Do not replay an old override alone
  or replace Live registry/topics from a tracked Source snapshot.
- The adapter issues only fixed Docker GET log calls over the existing socket.
  A read-only socket mount still grants daemon authority; no generic command or
  Docker mutation API is added. No new daemon, provider, credential or model.

## Durable state and independent stages

| Stage | Meaning | Failure handling |
|---|---|---|
| Capture | Redacted event and source cursor committed together to SQLite | Retain cursor/records for this source; continue other sources |
| Submit | Ordered bulk response assigns a valid hash to an accepted event | Persist valid siblings even if another item is rejected; retain/back off bad items |
| Confirm | Hash appears in a complete post-Telegram-flush receipt | Only then set `confirmed=1`; index/HTTP acceptance is insufficient |
| Search | Same event/hash appears with Telegram message correlation | Separate readback; successful pagination is not full historical coverage |

Event IDs, event timestamps, stdout/stderr provenance and existing rows survive
retry. Redaction precedes durable insertion; internal reasoning/transcript fields
are omitted. Native severity/level takes precedence, fatal→error, warning→warn;
stderr and message keywords do not imply an error. Docker frames reassemble
UTF-8 lines independently. Failed/oversized reads retain source cursors, never
silently skip retained logs. First capture defaults to the preceding24h, then
uses persisted cursors and the existing two-second overlap. An old message
cursor can simply mean a quiet/stopped source, not failed polling.

## Shared admission and retry policy

- At most100 rows per cycle and1000 recently accepted/unconfirmed rows; when full,
  capture and receipt confirmation continue while new submission waits in SQLite.
  Existing pre-repair excess drains without deleting state.
- One of every five selected positions prefers events within24h (newest first),
  four prefer older history (captured FIFO per Project). Registered Projects
  rotate in each lane; an empty lane lends its slots. SQLite persists selection
  positions with the correlated response update, including explicit rejections,
  so bad records and one-row batches cannot repeatedly monopolize the first slot.
- Accepted records and explicit rejected items wait the existing two-hour window
  before retry. `rejected_waiting_retry` is **not accepted** and is included in
  unsent, not in `accepted_unconfirmed`. A malformed whole response never assigns
  hashes or advances selection; a malformed individual item does not erase its
  valid siblings. Payloads are retained and rejection is visible in status.
- Receipt files are read once and then tailed. Incomplete last lines are not
  proof. Rotation/truncation/changed file metadata trigger reread. Cached validated
  history remains available if an accepted hash is attached later. Confirmation
  updates only currently pending matching rows, avoiding rewriting old confirmed
  rows or rescanning every archive on each tick. Restart reloads receipt evidence.

The Telegram send budget, Topic FIFO and static routing are unchanged. Previously
accepted work may delay new admission. No exactly-once, maximum latency or complete
historical index coverage is promised. The legacy `/ingest/bulk` migration lane is
separate from Canonical Gateway development Producers; no direct fallback for them.

## Operational readback and finite capture

From the verified Live checkout, inspect the existing private metadata status:

```bash
python3 -m json.tool .tgs-state/conversation-collector/server-log-status.json
```

`observed_at` and `last_successful_tick` show cycle activity. `last_attempt_at`
is an HTTP attempt, not raw storage. Inspect `last_tick_error`, per-source
`capture_error`, queue counts, and rejected retry count. Compare `confirmed` over
time; historical receipt reconciliation also increases that count. Correlate an
actual event/hash/message for delivery evidence. This mode0600 file has no raw
payload, Topic ID or credential. A stale snapshot requires checking the existing
Compose owner and mounts, not launching a duplicate collector.

Finite backfill retains `--manifest`, `--outbox`, `--since`, `--url` and adds
explicit `--registry`, `--receipts`, `--archived-receipts`, `--capture-only`.
`--since` accepts durations such as24h/1h30m or timezone-qualified ISO timestamps;
existing cursors resume without rewind. Use a separately owned outbox if preparing
historical evidence; do not write the resident collector's outbox concurrently.
The CLI admits one bounded batch and reports pending state; it never promises
all-record drain. No queue/history deletion, topic recreation or automatic
credential/Source switch is part of recovery.
