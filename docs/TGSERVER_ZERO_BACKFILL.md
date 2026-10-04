# TGserver ZERO Historical Log Backfill

Status: Source design + read-only inventory implemented; replay is not approved or implemented
Generation: `TGserver ZERO`
vNext: `FALSE`

## Purpose

TGserver ZEROへ送信される前からServerに残っている実Logだけを、将来の承認済みBackfill対象として安全に特定する。

Backfillは「過去を推測して復元する機能」ではない。現時点で実体として残っているLogのみを対象にする。

```text
MISSING_HISTORY_RECONSTRUCTION=FORBIDDEN
FABRICATED_LOG=FORBIDDEN
CURRENT_TIME_REWRITE_OF_OLD_EVENT=FORBIDDEN
UNCLASSIFIED_REPLAY=FORBIDDEN
```

## Authority boundary

- Telegram = durable raw-log authority after successful delivery.
- Meilisearch = rebuildable search index; search hitだけではTelegram raw persistenceを証明しない.
- Server-local Log = Backfill candidate source only while it still physically exists; permanent authorityへ昇格しない.
- `/home/admin1/logs` remains temporary operational state under server-core Storage Lifecycle authority.

## Phase 0 — metadata-only inventory

Source:

```text
scripts/tgserver-zero-backfill-inventory.js
```

The inventory is intentionally read-only:

- requires one or more explicit `--root` arguments;
- reads directory entries and file metadata only;
- never reads Log file contents;
- never deletes, moves, truncates, rotates, uploads, or replays data;
- skips `.git`, `node_modules`, `dist`, `build`, `.next`, coverage/cache trees;
- caps recursion depth and candidate count;
- optionally inspects Docker container/log-driver metadata with `--docker` without reading container Log contents;
- marks every candidate `INVENTORY_ONLY_NOT_APPROVED`.

Default bounds:

```text
MAX_DEPTH=6
MAX_FILES=500
MAX_DEPTH_HARD_CAP=12
MAX_FILES_HARD_CAP=5000
```

The inventory reports only:

- project hint derived from the explicit root path;
- candidate path;
- byte size;
- filesystem mtime;
- format candidate inferred from the file name;
- Docker container/log-driver/log-path metadata when requested and available.

It deliberately reports:

```text
content_read=false
event_time_source=UNKNOWN_CONTENT_NOT_READ
sanitization_required=TO_BE_CLASSIFIED_BEFORE_REPLAY
replay_state=INVENTORY_ONLY_NOT_APPROVED
```

## Phase 1 — source classification gate

Every retained source must be classified independently before content parsing or replay.

Required fields:

```text
SERVER_LOG_SOURCE
RETAINED_LOG_RANGE
LOG_FORMAT
PROJECT_ID
EVENT_TIME_SOURCE
SANITIZATION_REQUIRED
DEDUP_KEY_OR_REPLAY_POLICY
```

Classification must prove, not assume:

1. the owning Project and ZERO `Pxxx` mapping;
2. the retained range actually available on Server;
3. whether each record carries an original event timestamp;
4. whether arbitrary user/secret/private payload can exist in the source;
5. the parser/sanitizer required for that exact format;
6. how repeated Backfill is prevented from creating duplicate Telegram raw records.

Unknown fields remain `UNKNOWN / NOT_VERIFIED` and block replay.

## Event time rule

Historical records must preserve their original event time.

Current ZERO Source separates:

```text
event_timestamp = producer/original event time
ingested_at      = TGserver-owned ingest time
timestamp        = legacy event-time alias
```

A source that cannot provide a trustworthy original event time is not silently rewritten as a current event. Its replay policy must be decided explicitly before use.

## Sanitization rule

Inventory never opens candidate files. Content parsing is a later bounded phase.

Before parsing a source, define an allowlist/parser that prevents replay of:

- Secret / Token / credential values;
- authorization headers;
- private/user payload where the Project contract forbids it;
- arbitrary raw request/response bodies not approved for System Log;
- filesystem or provider data outside the Project Log contract.

Do not use a generic regex-only sanitizer as proof that an unknown Log format is safe.

## Replay idempotency rule

Normal ZERO ingest dedup is not sufficient by itself as a permanent historical-import ledger.

`computeHash()` gives a deterministic event hash from Project/message/event-time bucket, but `ReceiptStore` has a bounded dedup retention window. Therefore a historical import repeated after the normal receipt window could otherwise send duplicate Telegram raw records.

Before replay implementation, each source must adopt a durable replay policy, for example a bounded import manifest/ledger keyed by immutable source identity + record fingerprint, or another evidence-backed mechanism with equivalent repeat-run safety.

Required property:

```text
REPEATED_BACKFILL_SAME_SOURCE=IDEMPOTENT_OR_FAIL_CLOSED
```

No durable replay policy = no Backfill execution.

## Phase 2 — bounded parse/dry-run

Not implemented yet.

Future dry-run must:

- parse only an explicitly classified source;
- emit counts/range/project/severity/error summaries, not full sensitive content;
- validate event-time parsing;
- validate Project ID mapping;
- run source-specific sanitization checks;
- compute replay fingerprints without sending anything;
- produce deterministic candidate/rejected/blocked counts;
- perform zero TGserver ingest and zero Telegram mutation.

## Phase 3 — approved replay

Not implemented and not approved.

Replay can begin only after all of the following are true:

```text
CURRENT_TGSERVER_EVENT_TIME_SOURCE_DEPLOYED=YES
TARGET_PROJECT_MAPPING_VERIFIED=YES
SOURCE_CLASSIFIED=YES
SOURCE_SANITIZER_VERIFIED=YES
DURABLE_REPLAY_POLICY_VERIFIED=YES
DRY_RUN_PASS=YES
MASTER_RUNTIME_APPROVAL=YES
```

Replay verification must separate:

```text
INGEST_RECEIPT
TELEGRAM_RAW_PERSISTENCE
MEILI_INDEX_VISIBILITY
CENTRAL_READER_RETRIEVAL
```

An `accepted` receipt alone is not full Backfill completion evidence.

## Current completion boundary

```text
BACKFILL_DESIGN=DEFINED
READ_ONLY_INVENTORY_SOURCE=IMPLEMENTED
READ_ONLY_INVENTORY_CI=PENDING
LIVE_SERVER_INVENTORY=NOT_EXECUTED
SOURCE_CLASSIFICATION=NOT_EXECUTED
DRY_RUN_PARSER=NOT_IMPLEMENTED
DURABLE_REPLAY_LEDGER=NOT_IMPLEMENTED
BACKFILL_REPLAY=NOT_IMPLEMENTED
BACKFILL_RUNTIME=NOT_EXECUTED
```

No merge, deploy, restart, recreate, Secret change, Cloudflare change, provider mutation, or vNext work is part of the inventory Source change.
