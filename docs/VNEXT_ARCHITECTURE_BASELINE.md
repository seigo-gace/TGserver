# TGS vNext — Architecture Baseline

Status: DRAFT / feature selection pending
Date: 2026-10-02 JST
Branch: `feat/tgserver-vnext-capability-20261002`

## 1. Purpose

TGserverをTelegram上のDurable Storage / Delivery / Search Gatewayとして、Consumer非依存のまま拡張可能にする。

この文書はv1.5を破棄しない。v1.5の稼働実装と設計判断を保持したうえで、2026年Telegram APIとcurrent code gapを反映するvNext差分設計の土台である。

## 2. Core responsibilities

TGserver owns:

1. ingest admission
2. deterministic classification / routing
3. Telegram delivery
4. Telegram object/file transport
5. durable delivery state
6. group/topic placement and lifecycle
7. Telegram locator management
8. retry / rollback / dead-letter
9. rebuildable search indexing
10. reconciliation / audit
11. rate control / scheduling / backpressure
12. generic operational APIs and metrics

TGserver does NOT own:

- Consumer business rules
- Consumer-specific entity models
- Consumer-specific billing/quota/purchase policy
- Consumer-specific workflow state
- AI semantic decision making

## 3. Authority hierarchy

vNextはAuthorityを明示する。

### 3.1 Payload authority

Durable payload committed to Telegram is authoritative.

### 3.2 Delivery authority

TGserver Durable Delivery Ledger is authoritative for the state of a requested operation.

### 3.3 Routing authority

TGserver Registry is authoritative for group/topic/generation placement.

### 3.4 Search authority

Meilisearch is a derived index only and must be rebuildable.

### 3.5 Cache authority

Redis is cache / coordination / lease / short-lived state. Redis loss must not destroy durable object identity or routing authority.

## 4. Canonical delivery state machine

```text
RECEIVED
  -> VALIDATED
  -> QUEUED
  -> TELEGRAM_COMMITTING
  -> TELEGRAM_COMMITTED
  -> INDEX_PENDING
  -> INDEXED
```

Failure branches:

```text
VALIDATION_REJECTED
DELIVERY_RETRY
DELIVERY_DEAD_LETTER
INDEX_RETRY
INDEX_DEGRADED
```

Rules:

- `accepted` must never mean `Telegram committed` unless Telegram acknowledgement is recorded.
- Meili failure cannot roll back a valid Telegram commit.
- Telegram failure cannot create a final searchable ghost record.
- Retry uses the same idempotency key.
- state transition must be monotonic except explicit operator recovery transitions.

## 5. Provider architecture

Telegram access is isolated behind provider contracts.

```text
TelegramProvider
  |- HostedBotApiProvider
  |- LocalBotApiProvider
  `- OptionalFutureMtprotoProvider
```

### 5.1 Required provider capabilities

- send text/topic message
- send document/object
- get file stream/path
- delete one/many messages when supported
- copy/forward message batch when supported
- create/edit/close/reopen topic
- pin/unpin marker
- resolve message by known locator where supported
- health/status
- capability declaration

### 5.2 Capability-driven behavior

Core code must not assume one fixed Telegram limit.

Provider reports capability facts such as:

```text
max_upload_bytes
max_download_bytes
supports_local_path_upload
supports_batch_delete
supports_batch_copy
supports_topic_management
supports_topic_listing
supports_rich_messages
provider_mode
```

Transport strategy is selected from capabilities, not Consumer identity.

## 6. Generic locator

Every durable Telegram object returns a structured locator.

```ts
type TelegramLocator = {
  provider_id: string;
  bot_slot: string;
  chat_id: string;
  message_thread_id?: number;
  message_id: number;
  file_id?: string;
  file_unique_id?: string;
  generation?: number;
};
```

Rules:

- `message_id` alone is not globally sufficient; `chat_id + message_id` is minimum message identity.
- topic ID is retained when the object belongs to a forum topic.
- `file_id` is provider/bot-specific reusable handle.
- `file_unique_id` is correlation/dedup metadata only, never a download handle.

## 7. Generic route model

Consumer domain names are not built into TGserver.

Candidate route contract:

```ts
type RouteKey = {
  namespace: string;
  owner_key?: string;
  stream_key: string;
  class?: string;
  priority?: number;
};
```

The registry maps RouteKey to:

```text
group pool
  -> group
     -> topic generation
```

TGserver treats route values as opaque identifiers except generic scheduling fields.

## 8. Group / topic lifecycle

### 8.1 Group

Group is a write-rate and storage distribution unit.

State candidates:

```text
ACTIVE
DRAINING
READ_ONLY
QUARANTINED
RETIRED
```

### 8.2 Topic generation

One logical stream may own multiple topic generations.

```text
stream A
  -> topic generation 1 [SEALED]
  -> topic generation 2 [ACTIVE]
```

Topic state candidates:

```text
ACTIVE
SEALED
REOPENED
DELETING
DELETED
QUARANTINED
```

Rotation is generic and may be triggered by configurable thresholds:

- message count
- estimated bytes
- age
- observed latency
- queue pressure
- operator request

Threshold values are benchmark-derived, not guessed constants.

## 9. Rate control architecture

Current single global bucket is replaced conceptually by hierarchical scheduling.

```text
Global bot budget
  -> Group/chat budget
     -> Priority/class queue
        -> operation
```

Inputs:

- official default limits
- configured safety margins
- Telegram 429 `retry_after`
- observed latency
- queue depth
- operation cost/class

Rules:

- `retry_after` is authoritative cooldown feedback.
- a busy group must not stall unrelated groups unnecessarily.
- large file lane must not starve log/control lane.
- reserved capacity can be assigned generically by priority class.

## 10. Worker lanes

Candidate isolated lanes:

```text
TEXT_DELIVERY
FILE_DELIVERY
CONTROL
RECONCILIATION
INDEX
```

Each lane has independent queue metrics and concurrency limits, while sharing global Telegram safety control.

## 11. File/object transport

### 11.1 Direct mode

Use when provider supports object size directly.

### 11.2 Chunk-manifest mode

Fallback when provider limits require chunking.

Manifest vNext candidate:

```json
{
  "schema_version": 2,
  "object_id": "opaque-id",
  "file_size": 123,
  "sha256": "...",
  "topic_id": 123,
  "chunks": [
    {
      "index": 1,
      "bytes": 123,
      "message_id": 456,
      "file_id": "...",
      "file_unique_id": "..."
    }
  ]
}
```

Integrity requirements:

- declared size verified on ingest
- object SHA-256 persisted
- chunk size verified
- full object hash verified after reconstruction
- manifest schema version explicit

## 12. Batch Telegram primitives

Where provider supports them:

- `deleteMessages`: recent rollback/cleanup batches up to 100 IDs
- `copyMessages`: migration/rebalancing without file re-upload
- `forwardMessages`: provenance-preserving migration when desired

Fallback to single-message operations when unsupported or semantically invalid.

## 13. Registry

The vNext Registry must represent:

- provider
- bot slot
- group pool
- chat ID
- route binding
- topic/generation
- lifecycle state
- capacity observations
- last verified timestamp
- marker/checkpoint locator

Static config can bootstrap the registry, but runtime authority and recovery rules must be explicit.

## 14. Durable Delivery Ledger

Minimum fields candidate:

```text
operation_id
idempotency_key
operation_type
route_key
state
attempt_count
next_retry_at
telegram_locator
payload_hash
created_at
updated_at
last_error_class
```

No Consumer-specific business payload is required in the ledger.

## 15. Reconciliation

Reconciliation checks:

1. registry route exists
2. active destination is writable
3. stored locator is structurally valid
4. known message/file references are retrievable when provider supports it
5. Telegram commit has corresponding ledger state
6. indexed document points to committed locator
7. orphan index entries are removed or rebuilt
8. missing index entries are reindexed
9. topic marker/generation agrees with registry

Bot API mode relies on known locators and markers.
Optional future raw API mode may add broader enumeration where legally/operationally accepted.

## 16. Search model

Search document should retain enough locator information to return to Telegram authority without an additional fuzzy lookup.

Generic searchable fields candidate:

```text
record_id
namespace
stream_key
class
priority
message
created_at
payload_hash
provider_id
chat_id
message_thread_id
message_id
```

Search index version must be explicit. Rebuild must be deterministic.

## 17. API surface direction

Existing endpoints remain compatibility contract until migration is approved.

vNext candidate endpoints:

```text
GET  /v1/capabilities
GET  /v1/health
GET  /v1/ready
GET  /v1/live
POST /v1/records
POST /v1/records/bulk
GET  /v1/operations/:id
POST /v1/search
POST /v1/admin/reconcile
POST /v1/admin/reindex
POST /v1/admin/routes/:id/rotate
```

Exact API is not final until feature selection is approved.

## 18. Observability

Required dimensions:

- ingest accepted/rejected
- Telegram commit success/failure
- 429 count and retry_after distribution
- per-group throughput
- queue depth
- queue wait duration
- direct vs chunk transport counts
- upload/download bytes and latency
- index lag
- DLQ size
- reconciliation drift
- provider health

OpenMetrics endpoint is preferred for generic integration.

## 19. Security baseline

- Telegram bot token never exposed in API/log/search payload.
- internal API uses explicit authentication contract.
- constant-time secret comparison where shared token is used.
- request body and stream size limits.
- temp path and filename sanitation.
- no secrets in error responses.
- provider credentials isolated by bot slot/provider.
- future webhook receiver uses Telegram `secret_token` verification.
- destructive admin operations are authenticated, idempotent and audited.

## 20. Compatibility and rollout

No in-place production replacement.

```text
main current runtime
        |
        | unchanged
        v
vNext branch
  -> unit tests
  -> provider contract tests
  -> local integration tests
  -> Telegram test group E2E
  -> load/rate benchmark
  -> restore/reconciliation drill
  -> handover report
  -> Master approval
  -> controlled switch
```

Rollback must be possible without mutating old main state beyond explicitly migrated registry versions.

## 21. Design decisions still pending

Master review is required before finalizing:

1. Hosted Bot API only vs optional Local Bot API provider in first vNext release.
2. Whether MTProto adapter research continues beyond audit-only.
3. Initial group-pool placement strategy: static weighted vs automatic placement.
4. Topic rotation trigger set.
5. sync Telegram commit API vs async operation token for high-throughput ingest.
6. Rich Messages operator adapter priority.
7. migration/rebalancing support using copyMessages in first release or later.
8. metrics stack and retention.

Until these are decided, this file is architecture baseline, not final implementation specification.
