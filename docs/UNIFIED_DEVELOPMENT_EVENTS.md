# TGserver ZERO Development Event integration

This contract extends ZERO; it does not introduce vNext, a second search engine, or a new public endpoint. Production residency remains Docker Compose. Current Source is on the feature branch; production activation and live Telegram evidence are separate gates.

## Contract and ownership

`src/ingest/development-event.ts` is the canonical v1 contract and redaction/validation implementation. Gateway vendors the identical file at `src/part/development-event.ts`. Changes require byte-for-byte parity verification, coordinated consumer validation and a version change for incompatible contracts. No duplicate event-type enum is introduced in producers.

Events contain immutable `event_id`/`occurred_at`, surface, source instance, session/turn/change-unit context, repository/stream, observable event type, severity, summary, details, evidence and privacy flags. Internal reasoning is forbidden. Producer `ingested_at` and Project IDs are rejected. TGserver assigns acceptance time once and preserves it across retry/recovery.

The authoritative repository/stream mapping remains `.github/tgserver-zero-project-map.json`; normal routing still resolves the owning registry and provisioned severity topic. Topic creation reason is the existing project severity log category. No new topic is created by this adapter. Missing mapping is `UNKNOWN_PROJECT_MAPPING`, not an inferred P number. In particular `seigo-gace/gace-dev-kb` currently has no ZERO mapping.

## Gateway ingress

`POST /internal/webhooks` accepts signed JSON CloudEvents. The router runs before the legacy JSON parser, authenticates exact raw bytes using the existing Gateway Standard Webhooks outbound signature format, checks transport timestamp tolerance, then parses and validates. CloudEvent ID/type/time must equal the canonical event ID/type/occurrence time. Config-owned source identity must match `source_instance`; its repository must be allowlisted.

Runtime injection contracts (names only; no values in Git):

- `TGS_GATEWAY_SIGNING_SECRET`: same approved signing contract used by the Gateway destination; separate from inbound producer authentication.
- `TGS_GATEWAY_SOURCES`: JSON object of exact CloudEvent source identities to permitted repositories; default `{}` denies all.
- Producer `DEVLOG_GATEWAY_URL` / `DEVLOG_HMAC_SECRET`: approved source-specific Gateway endpoint and injected HMAC contract. No new Vault registration or credential creation is performed by Source work.

An empty signing contract returns 503. Invalid signature/time returns 401; unauthorized source/repository returns 403; invalid schema/mapping returns 422; event-ID/content conflict returns 409. Delivery/index/checkpoint failure returns retryable 503 without exposing provider exception/payload/credential text.

## Persistence and retry

Gateway owns durable ingress, Event/Delivery/Outbox transaction, queue transport, replay and emergency spool. A Producer receipt confirms Gateway durable acceptance only, never Telegram or search completion.

The new TGserver route uses the existing router, batcher, group limiter and Meili client through a thin adapter. Its buffer shares the group limiter but has no legacy hash/index callback. It serializes the canonical JSON into Telegram raw content, instead of rendering only a message's top-level `text`. Existing `/ingest`, `/ingest/bulk`, `/search` and user storage behavior remain compatible.

TGserver recovery state under `.tgs-state/development-events` records canonical redacted event, mapped project, server acceptance time, Telegram receipts and completed-index state. Files are atomically renamed and fsynced. Event identity includes repository, stream, trusted source instance and event ID. Same-event retries and concurrent calls in one adapter serialize; separate writers sharing one checkpoint fail closed with an exclusive per-event lock. Changed retry content never overwrites a prior event.

Order: route validation -> immutable checkpoint -> confirmed Telegram flush -> save raw receipts -> completed Meili task -> save index completion -> `x-gace-accepted: true`. Index failure returns 503 and retries indexing from saved raw receipts without a second Telegram send. A duplicate of a completed event returns the original acceptance time and receipts.

A process crash leaves its checkpoint lock for operator recovery. Verify the exact writer is gone and checkpoint integrity before removing that exact lock under approved runtime recovery. Never delete checkpoints or a live writer's lock generically. A crash/unknown response between Telegram acceptance and durable receipt save can produce at-least-once raw duplication; exactly-once Telegram delivery is not claimed. Gateway replay must reuse the original event.

`/search` additionally supports exact `event_id`, `event_type`, `session_id` and `repository` filters; legacy pagination/project/severity/time filters are retained. Canonical metadata are indexed as filterable fields. Full-text fuzzy hits alone are not dedup evidence. Accepted/indexed events do not prove full historical index coverage; the existing central Reader retains that limitation.

## Producer reuse and migration

`collector/devlog_producer.py` is the shared stdlib durable SQLite outbox producer, also vendored identically into the KB consumer. It redacts before SQLite insertion, freezes event bytes, rejects conflicting IDs, signs fresh transport timestamps, refuses redirects and marks Gateway acceptance only after a valid durable 202 receipt. SQLite WAL/synchronous FULL preserves pending work. Failed sends remain pending; retry uses the same payload and occurrence time.

`conversation_collector.py` retains Codex/inbox/snapshot readers and existing direct-delivery checkpoint. Canonical capture has a separate `gateway_captured` table and outbox so a legacy marker is never mistaken for Gateway delivery. Repository identity comes from actual Git remote at session cwd or an explicitly configured repository contract. Missing identity blocks only that event. Canonical inbox events also support tool/command/test/mutation/checkpoint types supplied by an observable producer.

Gateway is the default path. Legacy direct `/ingest/bulk` requires explicit `TGS_DIRECT_MIGRATION_COMPAT=1`. The Compose configuration propagates contract names only. Source deployment requires approved credentials/route configuration; no runtime switch has been performed.

The IDE bridge projects only explicit visible user/assistant messages with occurrence timestamps, redacts on the PC before remote writes, and preserves stable per-message IDs across changed snapshots. Raw SQLite/WAL/SHM and opaque JSON snapshots are blocked until a validated visible-message decoder exists. The server's raw-source backup is disabled: it could retain credentials and internal reasoning. Existing historical source/backup files are not deleted by this change. PC extension packaging/installation and actual Cursor client verification remain pending.

## Retention and recovery

- Telegram remains durable raw authority; Meili is the rebuildable search layer.
- Gateway DB/outbox/spool retention uses Gateway operations authority.
- Producer SQLite and TGserver event checkpoints are owner-controlled recovery data, not cache. Pending/unknown work and dedup state are retained; no automatic TTL purge is introduced.
- Outbox backup uses a consistent SQLite backup API; integrity check and a representative reopen/retry are required before restore is called verified.
- Checkpoint backups require an owner-approved snapshot boundary, checksum verification and a representative receipt/index recovery test. Runtime backup scheduling/restore is NOT_VERIFIED.
- No lifecycle policy, shared registry, secret broker or server-core Authority is mutated here.

## Verification boundaries

Automated gates cover canonical schema/type/privacy, exact signatures, mapping, conflict/dedup, time separation, failure/recovery and existing APIs. Python producer tests exercise actual HTTP rejection/retry and SQLite reopen; the client projection test checks redaction and stable visible IDs.

`scripts/unified-devlog-e2e.cjs <gateway-checkout>` uses compiled Gateway and TGserver with isolated PostgreSQL/Redis/Meili. It verifies five surfaces, signed GitHub issue/comment relay payloads, durable outbox publication, duplicate/content conflicts, TGserver retry and exact-event Meili retrieval with matching raw content/correlation. Its Telegram sender is explicitly a test double. This is a laboratory integration PASS, not real GitHub webhook registration, PC/client execution, Telegram provider delivery or production PASS.

KB admission is owned by `gace-dev-kb/scripts/promote_tgserver_knowledge.py`. Raw logs never enter KB unconditionally. Existing MVS index/MCP remain the reuse engine; no model download or new MCP implementation is needed.
