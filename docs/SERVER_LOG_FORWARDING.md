# ZERO operational log forwarding

This opt-in adapter extends the existing conversation collector. It does not
create a gateway, service, model, credential, Project ID, or Telegram topic.
`collector/server-log-projects.json` maps confirmed production container names
to the existing ZERO registry. Test/staging/other-agent containers are excluded.

The collector reads timestamped stdout/stderr through Docker's Unix socket,
using only hardcoded GET `/containers/<manifest-name>/logs`. It needs the host
socket group and an explicit production deployment approval. A read-only socket
mount does not make Docker authorization read-only; the adapter's code issues no
mutation calls, but the socket grants Docker daemon access to this process.

Source is opt-in through `docker-compose.server-logs.yml`. Activation also needs
the selected immutable GitHub collector Source bound at `/app`, preserving the
existing Source mounts, state, inbox and conversation behavior. Runtime override
and exact revision must be recorded before recreate. Never overwrite live Topics.

Redaction happens before SQLite insertion. Explicit reasoning/transcript fields
or text markers are omitted. Ordinary operational log text is preserved.
The durable queue lives in the existing collector state as `server-stdout.sqlite`.
Docker occurrence timestamps and per-line identities survive retry. A two-second
cursor overlap catches boundary lines; `INSERT OR IGNORE` deduplicates capture.
HTTP acceptance is a pending state. Only the existing post-Telegram-flush receipts
close queue records. Accepted records wait two hours before retry to let a large
catch-up drain under the real 20 messages/min group limiter. Records are retained.

This is an explicit legacy ZERO migration path (`/ingest/bulk`), separate from
the canonical Gateway migration. No automatic direct fallback is introduced for
Gateway Producers. At-least-once ambiguity remains if Telegram accepts a message
before a crash/receipt failure. No exactly-once or complete historical coverage
claim is made. The initial catch-up covers retained logs in the preceding 24h;
future active collection uses durable per-container cursors. Oversized or malformed
Docker responses retain cursors instead of silently skipping source data.

`scripts/server-log-backfill.py` is the finite operator catch-up command. Its
durable database can be imported with SQLite backup into the existing collector
state before activation; this avoids resending accepted catch-up records.

Asteria has repository `seigo-gace/asteria`, ZERO Project `P007`, provisioned
topics and a newly created server workspace. Its application is not running yet;
workspace creation was logged to P007. Its existing runtime producer is on PR #2.
Project creation does not imply translation application activation.

Detailed runtime verification is deferred by Master. Activation must still be
distinguished from Source/build, and acceptance from actual Telegram persistence.

## Native levels and stream provenance

Structured `severity`, then `level`, preserve error/warn/info/debug/trace;
only fatal→error and warning→warn are normalized. Body keywords never change
severity. The explicit bracket prefix policy is restricted to ai-llama-router:
60/60 bounded real retained samples on 2026-10-06 UTC had an anchored `[INFO]`
prefix. Sources without a verified format use deterministic info fallback.
Fallback is labelled as fallback, rather than claiming an absent native level.

The existing message JSON contains bounded `source_stream` (stdout/stderr) and
`classification_basis` (native/explicit_prefix/fallback). stderr does not imply
error. Docker multiplex frames retain their stream and reassemble split UTF-8
lines independently. Event identity includes stream, preserving identical text
on both streams. No ZERO API/schema or service is added.

Existing SQLite rows, acceptance state and flush receipts remain intact. Stream
identity changes apply only to newly captured rows; when later approved for
activation, the two-second cursor overlap can recapture boundary records under
the new identity. Do not clear the existing queue or widen the capture window.
Existing lane ambiguity cannot be repaired by inferring missing provenance.

### Historical source versus production — 2026-10-07

The 2026-10-07 change is Source/CI only until PR #26 merge and deployment approval.
At that checkpoint the d5dae0c collector used keyword classification and discarded Docker
stream identity. Native-level/provenance runtime PASS is therefore not claimed.
The historical baseline has 22 explicit mappings; the dated operational repair below records its exact replacement. P014 is exclusively a Gateway KB
producer lane, never a container mapping. Unknown and test/staging/forensic/
personal/Cloudflare/conversation-only containers are not automatically enrolled.
Double-ingest risks do not authorize disabling either producer without actual
same-event evidence and a coverage decision.

## 2026-10-29 JST operational repair

A missing legacy container (`ai-llama-router`) aborted the whole tick before
receipt confirmation/delivery. Each source now retains its own failed cursor
and reports a bounded error code on transitions; healthy sources and queue
forwarding continue. Missing sources are not silently called healthy. The retired, nonexistent `ai-llama-router` is explicitly removed from the active manifest after confirming its existing replacement; its queued logs and durable cursor remain intact.
The verified existing `ai-core-model-gate` container replaces that active mapping at P009;
no auto-discovery/enrollment or model invocation is introduced.

Archived TG flush receipts are read through an explicit read-only mount and
`SERVER_LOG_ARCHIVED_RECEIPTS`. Confirmation uses an indexed hash lookup, avoiding
a full queue scan per receipt. No rows, payloads, cursors or old identities are
rewritten or deleted. The roughly 213k pending records observed at task start
remain retained and require measured draining; this is not immediate full catch-up.

The repair was reflected on 2026-10-29 JST at code Source `9d0022e`.
Current #50 records exact Source/mount parity and actual runtime readback. New
source-stream identities may recapture the existing two-second overlap; they do
not authorize widening the capture window or claiming exactly-once delivery.
Conversation collection continues on the same existing container and state.

Forwarding admits at most 1,000 recently accepted/unconfirmed rows (the existing
two-hour retry window), with batches of at most 100. When full, capture and flush
confirmation continue but new submissions wait in SQLite. Existing pre-repair
excess drains naturally; no accepted record or Telegram raw is deleted. This
bounds new admission rather than claiming a hard Telegram queue bound or
exactly-once retries after ambiguous delivery.

## Freshness alongside catch-up — 2026-10-29 JST

Global row FIFO let a busy Project and October 6 catch-up delay October 29 logs.
The existing outbox now allocates one of every five admitted positions to
recent (last 24h event-time) records, newest first; the other four serve older
records in per-Project captured order. Registered Projects rotate in both lanes.
If either lane is empty, its slots serve the other. SQLite persists the position
and Project cursors with validated acceptance, including across one-row batches
and process restarts. All retained payloads and identities stay unchanged.
This is selection within the existing producer, not a new Group scheduler.
The current accepted ceiling still takes priority; already accepted backlog
must drain before any new admission. No maximum delivery delay is promised.

For an operational readback use the existing private state file:

```bash
python3 -m json.tool .tgs-state/conversation-collector/server-log-status.json
```

Run from the verified live checkout. `observed_at`/`last_successful_tick` report
collector activity; `last_attempt_at` reports submission, not Telegram delivery.
Compare `confirmed` over time and correlate an actual hash/message for delivery.
`capture_error` is source-specific; a quiet source's old message cursor alone is
not failure. Snapshot content is metadata-only and mode0600. It is not a new API
or an instruction to create another logging bot.
