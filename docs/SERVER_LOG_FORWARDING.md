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
