# TGserver vNext — Design Delta

Status: ACTIVE DESIGN DELTA / IMPLEMENTATION IN_PROGRESS
Date: 2026-10-03 JST
Baseline: `docs/SPEC_v1.5.md` + `docs/DESIGN_DECISIONS.md` + current main `499d8077612a6acb6c34917f69ecb0ba77b5a2fe`
Target: `docs/VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md`
Branch: `feat/tgserver-vnext-capability-20261002`

## 1. Purpose

v1.5/currentを履歴消去で上書きせず、vNextで意図的に変えるArchitecture / Contract / Ownershipと、そのSource実装到達点を追跡する。

本DocumentはTarget DesignそのものでもProduction完了宣言でもない。`Applied/Verified Boundary`は実Source/Test/CIで確認できた範囲だけを示し、Deploy / Runtime Switch / Production Migration / Route Activationは別Gateとして扱う。

## 2. Delta Summary

| ID | v1.5/current | vNext Target | Reason / Evidence | Compatibility / Rollback |
|---|---|---|---|---|
| D-001 | Meili先行、Telegram fire-and-forgetのcurrent ingest | Durable Ledger + Telegram commit first + Index second | Ghost index/未送達acceptedを防ぐ | Legacy `/ingest`はcutoverまで保持 |
| D-002 | Receipt/Bloom/LRU中心dedup | Durable idempotency key + request hash + Operation Ledger | restart-safe retry / duplicate防止 | Legacy receipt path保持 |
| D-003 | 1 global token bucket | Provider→Bot→Group→Class→Tenant scheduler | multi-Bot/Group isolation | current limiter保持 |
| D-004 | static Project→Group mapping | generic Route→Pool→Group→Topic Generation | Consumer非依存・rotation | old mapはimport/compat evidence |
| D-005 | JSON registry/topic state | Durable Control Store Registry | concurrency / recovery / API provisioning | JSONはbootstrap evidence |
| D-006 | one Bot client | Provider/Bot Slot Pool | failover / cooldown / capacity | current Bot unchanged |
| D-007 | Hosted API固定 | Provider abstraction: Hosted + Local | transport capability差をCoreから分離 | Hosted providerでcurrent相当動作 |
| D-008 | fixed 19MiB chunk | capability-driven direct/chunk | Provider capability活用 | Manifest v1 legacy readは移行時保持 |
| D-009 | Manifest v1 | Manifest v2 logical object/version/hash/encryption/layout/locator | integrity / replica / generic Object | old payloadをschema都合で破壊移動しない |
| D-010 | 1 User = 1 Topic | generic Tenant/Namespace/logical Route | Consumer modelをCoreから除去 | legacy adapterで移行 |
| D-011 | single app storage Group | generic Group Pools + spare/recovery lanes | throughput/failure isolation | current Group保持 |
| D-012 | manual/static Topic lifecycle | provision/seal/rotate/drain/quarantine lifecycle | API-first operations | Group作成自体はbootstrap |
| D-013 | Meili log index only | generic Event index/search + deterministic rebuild | Event/Object/Search統合 | current index共存可 |
| D-014 | Redis mapping/locksに重要state混在 | Redis only cache/lease/coordination | Redis lossでidentityを失わない | legacy keysはretirementまで保持 |
| D-015 | per-message delete + cached state | tombstone-first durable delete + attempt journal | crash-safe atomic semantics | current deleteはlegacy adapter |
| D-016 | no generic replica | independent replica / failover / self-heal | managed reliability | replica_count=0相当でsingle-copy互換 |
| D-017 | no L1/L2 Object cache architecture | RAM + NVMe rebuildable cache | read効率 | cache lossはcorrectnessに影響させない |
| D-018 | `/health` `/ingest` `/search` `/internal/storage/*` | canonical `/v1` Data/Control/Search API | stable external contract | old endpointsはapproved deprecationまで保持 |
| D-019 | no generic commercial provisioning | external Sales Plane→generic Control API | paymentをTGserver Coreへ持たない | channel-neutral |
| D-020 | no product entitlement contract | monthly/annual flat + storage entitlement mirror | Master decision | usage telemetryはbilling authorityにしない |
| D-021 | ad-hoc Telegram client | provider contract/capability matrix | API/library evolution isolation | current libraryはadapter behind |
| D-022 | limited operator visibility | metrics/health/ready/capabilities/operator | measurable operation | operator adapterはoptional |
| D-023 | internal error category露出余地 | safe versioned external error contract | secret/internal leak防止 | internal diagnosticsはoperator側 |
| D-024 | no formal uncertain-ack state | `AMBIGUOUS_PROVIDER_ACK` + evidence reconcile | timeout≠non-delivery | blind retry禁止 |
| D-025 | no S3/WebDAV | adapters over Native Core | standard client adoption | optional adapters |
| D-026 | physical Group identity中心 | UUID `group_id` + stable `group_key` + unique chat identity | operator labelとDB identity分離 | bootstrap labels remain evidence |

## 3. Authority Delta

### v1.5/current

```text
Telegram payload
JSON registry/state
Redis
Meili
Receipt files/cache
```

### vNext

```text
Telegram committed payload = physical durable payload authority
PostgreSQL Control Store = logical identity / registry / ledger authority
Meili = rebuildable derived search index
Redis = cache / lock / lease / coordination only
L1/L2 = rebuildable Object cache only
External Sales Plane = payment/subscription authority
TGserver entitlement mirror = generic service activation authority
```

No derived/index/cache layer may silently become logical identity authority.

## 4. Current Source Evidence

### D-001 / D-002 / D-024 — Correctness / Idempotency / Ambiguous Ack

`src/ingest/vnext-pipeline.ts` + `src/control/{operation-ledger,postgres-operation-ledger}.ts` implement:

1. idempotency reservation;
2. logical route resolution;
3. `DELIVERING` persistence before Provider I/O;
4. Telegram/provider acknowledgement;
5. exact locator persistence;
6. derived index;
7. `COMPLETED`.

Unknown provider outcome becomes reconciliation-required and cannot be blindly resent. `src/reconcile/*` implements evidence-based resolution foundation.

Legacy `src/ingest/pipeline.ts` remains unchanged until explicit cutover.

### D-003 / D-006 / D-007 — Scheduler / Provider-Bot

Implemented:

- measured Group Placement;
- measured Bot selection;
- Provider→Bot→Group→Class→Tenant hierarchical admission;
- starvation-resistant Work Queue;
- durable Provider/Bot/Group assignment Registry;
- Provider capability revision CAS;
- cooldown/health evidence;
- allow-listed opaque credential resolver;
- Hosted Event sender;
- Hosted Forum Topic creator;
- Hosted Object `sendDocument/getFile/download/deleteMessage` transport;
- exact historical Locator→original Provider/Bot transport resolver.

Write path selects from active Group assignments. Historical read/delete path does **not** replace stored `bot_slot_id` with another Bot; ACTIVE/DRAINING original resource is resolved from durable state. Local Bot API concrete provider remains pending.

### D-004 / D-005 / D-010 / D-012 / D-026 — Durable Routing / Control

Migrations `0003..0008` and Registry/Control modules implement:

- Group Pool / Group / Route / Topic Generation;
- stable `group_key` and unique Telegram chat identity;
- crash-safe Topic provision journal;
- Tenant / Namespace / Entitlement lifecycle;
- Route starts READ_ONLY and requires explicit activation;
- API Credential issue/auth/revoke with one-time secret return and HMAC verifier in DB.

`migrations/0013_vnext_object_route_bindings.sql` adds durable logical Object→Route binding. This deliberately prevents public/native Object identity from becoming physical Telegram Group/Topic identity.

### D-008 / D-009 — Object Transport / Manifest v2

Implemented:

- strict Manifest v2 parser/serializer;
- direct/chunk planning from verified Provider capability + injected policy;
- Durable Object/ObjectVersion/Chunk metadata (`0009`);
- crash-safe Object Chunk Attempt Journal (`0010`);
- Object→Route durable binding (`0013`);
- Native Object write coordinator.

Write coordinator makes Object Version visible only after all physical chunks are proven committed and metadata validates count/bytes. Unknown upload outcome is journaled as ambiguous and not blindly resent.

### D-015 — Crash-safe Delete

`0012_vnext_object_delete_attempts.sql` + Object Delete Journal/Lifecycle/Coordinator implement:

- logical tombstone first;
- per-chunk durable delete intent;
- explicit NOT_COMMITTED-only retry;
- unknown delete outcome→reconciliation-required;
- finalize only after primary physical delete evidence and replica retirement.

### D-016 — Replica / Failover

`0011_vnext_object_replicas.sql` + Replica Store implement independent physical replica metadata and integrity lifecycle:

```text
STAGING -> HEALTHY -> DEGRADED -> REPAIRING -> HEALTHY
```

Replica chunk bytes/hash must match canonical primary chunk metadata and may not reuse a primary Telegram message.

`postgres-object-replica-read-store.ts` + `vnext-resilient-object-reader.ts` add Primary-first verified Replica read failover:

- only `HEALTHY` replicas are candidates;
- candidate chunk order/count must be complete;
- each replica chunk bytes/hash is checked against canonical Manifest;
- downloaded chunk bytes/hash and whole-object bytes/hash are reverified;
- multiple healthy replicas are tried deterministically when one is unreadable/corrupt.

Physical replica copy/repair/self-heal worker is still pending. Therefore D-016 remains PARTIAL.

### D-017 — Rebuildable Object Cache

`cache/vnext-object-cache.ts` implements:

- bounded L1 memory LRU;
- filesystem/NVMe-compatible L2 with atomic replacement;
- hash validation;
- tiered read-through;
- ordered bounded concurrency helper.

Cache is explicitly non-authoritative. Concrete production Redis/NVMe composition and benchmark sizing remain pending.

### D-013 / D-018 / D-023 — Search and Canonical API

Source boundaries implemented:

- `/v1/events`
- `/v1/search`
- `/v1/objects`
- generic `/v1/control/*`

Credential principal fixes Tenant/Namespace and rejects Caller identity override. Normal Data API responses do not expose raw Telegram chat/topic/message/file locators.

`VNextNativeObjectRuntime` unifies logical Object register/write/read/delete. `GatedVNextRuntime` exposes Event and Native Object operations only behind default-OFF explicit `isolated` runtime gate.

Production Express mount/composition remains pending, so D-018 is PARTIAL.

### Migration Safety

`control/vnext-migration-runner.ts` implements:

- one SQL session;
- transaction;
- advisory lock;
- migration checksum fence;
- database-ahead rejection;
- rollback on failure.

Concrete production PostgreSQL Pool/client and actual production migration/rollback rehearsal remain pending.

## 5. Telegram Bootstrap Evidence

Isolated vNext resources are already created and read-only verified:

```text
Groups = 7/7 verified Forum Supergroups
Bots = 2/2 verified
Bot x Group bindings = 14/14 PASS
```

This verifies Telegram bootstrap capability only. It does **not** imply:

- Production Control Store population;
- Pool/Group activation;
- Route activation;
- production traffic switch;
- Deploy.

Existing Legacy Groups/Bot remain separate.

## 6. Compatibility / Migration Contract

During migration:

```text
legacy endpoints
  -> compatibility adapter
     -> vNext Core
```

Principles:

- existing physical Telegram history is not destructively rewritten for schema aesthetics;
- old logical data may be backfilled/migrated when cutover flow is approved;
- new logical identity is Tenant/Namespace/Object/Event, not User→physical Topic;
- `group_key` and Object→Route are additive logical identities;
- current main/runtime/Bot/Group remain unchanged until explicit switch approval;
- pre-service Test Data may be discarded/re-generated where Authority explicitly permits, but correctness E2E must still pass before activation.

## 7. Rollback Contract

Before cutover:

- main unchanged;
- PR Draft/Open/Unmerged;
- current Bot/Group unchanged;
- vNext resources isolated;
- no production migration;
- no active production vNext route;
- no production traffic routed to vNext.

Canary/rollback procedure must be exercised before full switch. No destructive deletion of Legacy Telegram history is assumed as part of Source implementation.

## 8. Applied Commit Tracking

`verified boundary` means feature presence is confirmed at that exact Source SHA even if the introducing commit was earlier.

| Delta | Applied Source / Verified Boundary | Verification | Status |
|---|---|---|---|
| D-001 | current vNext boundary `48b3d9d8...` | TGS CI #166 SUCCESS | PARTIAL — vNext Telegram-first coordinator implemented; Legacy `/ingest` not switched |
| D-002 | `48b3d9d8...` | CI #166 | PARTIAL — durable idempotency/ledger complete in Source; production DB composition pending |
| D-003 | `48b3d9d8...` | CI #166 | PARTIAL — measured scheduler/admission implemented; benchmark policy pending |
| D-004 | `48b3d9d8...` | CI #166 + real PostgreSQL | PARTIAL — durable Route/Pool/Group/Generation implemented; actual Control Store activation pending |
| D-005 | `48b3d9d8...` | CI #166 + real PostgreSQL | PARTIAL — durable Registry/migration safety source implemented; production execution pending |
| D-006 | `48b3d9d8...` | CI #166 | PARTIAL — Provider/Bot pool + exact historical locator resolution; failover drill pending |
| D-007 | `48b3d9d8...` | CI #166 + external Bot verification | PARTIAL — Hosted provider concrete transport exists; Local provider pending |
| D-008 | `48b3d9d8...` | CI #166 | PARTIAL — capability-driven direct/chunk plan + hosted object transport; real Telegram Object E2E pending |
| D-009 | `48b3d9d8...` | CI #166 + real PostgreSQL object integration | PARTIAL — Manifest v2/Object metadata/write-read-delete Source implemented; migration/cutover pending |
| D-010 | `48b3d9d8...` | CI #166 | PARTIAL — generic Tenant/Namespace/Route/Object binding implemented; Legacy consumer lane not switched |
| D-012 | `48b3d9d8...` | CI #166 + real PostgreSQL | PARTIAL — crash-safe Topic provisioning Source complete; real Telegram provisioning E2E pending |
| D-013 | `48b3d9d8...` | CI #166 | PARTIAL — vNext Meili adapter + `/v1/search`; reindex/restore pending |
| D-014 | `48b3d9d8...` | Source review + CI #166 | PARTIAL — vNext correctness identity in PostgreSQL; Legacy Redis-dependent lane remains until cutover |
| D-015 | `48b3d9d8...` | CI #166 | PARTIAL — crash-safe delete Source complete; real Telegram delete/reconcile drill pending |
| D-016 | `48b3d9d8...` | CI #166 + Replica real PostgreSQL integration | PARTIAL — metadata/integrity + verified read failover; physical copy/repair/self-heal worker pending |
| D-017 | `48b3d9d8...` | CI #166 | PARTIAL — rebuildable L1/L2 foundation; production composition/benchmark pending |
| D-018 | `48b3d9d8...` | CI #166 | PARTIAL — `/v1` source/runtime boundaries implemented; Production HTTP mount pending |
| D-019 | design/control source boundary | docs + CI #166 | PARTIAL — generic Control API exists; external sales provisioning E2E pending |
| D-020 | design authority | docs | DESIGN FIXED — billing remains external; entitlement runtime activation pending |
| D-021 | `48b3d9d8...` | CI #166 | PARTIAL — provider/capability boundaries implemented |
| D-022 | target only | — | PENDING |
| D-023 | `48b3d9d8...` | API contract tests | PARTIAL — safe public responses present; production operator diagnostics pending |
| D-024 | `48b3d9d8...` | CI #166 | PARTIAL — ambiguous ack/reconcile foundation implemented; real failure drill pending |
| D-025 | target only | — | PENDING — S3/WebDAV adapters |
| D-026 | `48b3d9d8...` | CI #166 + real PostgreSQL + 7/7 external Group verify | PARTIAL — durable group identity exists; production population pending |

## 9. Current Verification Boundary

Latest verified Source implementation boundary:

`48b3d9d8b397413e483cd71baeef1e2ea090727f`

GitHub Actions `TGS CI` run #166: **SUCCESS**.

Verified in Source/CI:

```text
BUILD=PASS
UNIT_CONTRACT_REGRESSION=PASS
EPHEMERAL_POSTGRESQL_16=PASS
ROUTING_GROUP_OBJECT_REPLICA_INTEGRATION=PASS
NATIVE_EVENT_SEARCH_OBJECT_API_CONTRACTS=PASS
HOSTED_OBJECT_TRANSPORT=PASS
OBJECT_WRITE_READ_DELETE_COORDINATORS=PASS
OBJECT_NO_BLIND_RETRY_JOURNALS=PASS
HISTORICAL_LOCATOR_TRANSPORT_RESOLUTION=PASS
VERIFIED_REPLICA_READ_FAILOVER=PASS
VNEXT_EVENT_AND_OBJECT_RUNTIME_GATE=PASS
TELEGRAM_BOOTSTRAP_GROUPS=7/7 VERIFIED
TELEGRAM_BOOTSTRAP_BINDINGS=14/14 PASS
```

Not verified/executed:

```text
PRODUCTION_POSTGRES_POOL=NOT_IMPLEMENTED
PRODUCTION_MIGRATION_EXECUTION=NOT_EXECUTED
PRODUCTION_ROLLBACK_REHEARSAL=NOT_EXECUTED
VNEXT_CONTROL_STORE_POPULATION=NOT_EXECUTED
VNEXT_POOL_GROUP_ROUTE_ACTIVATION=NOT_EXECUTED
PRODUCTION_HTTP_V1_MOUNT=NOT_EXECUTED
REAL_TELEGRAM_EVENT_OBJECT_E2E=NOT_EXECUTED
REPLICA_PHYSICAL_COPY_REPAIR_SELF_HEAL=NOT_IMPLEMENTED
LOCAL_BOT_API=NOT_IMPLEMENTED
CONCRETE_REINDEX_RESTORE=NOT_IMPLEMENTED
S3_WEBDAV=NOT_IMPLEMENTED
BENCHMARK=NOT_EXECUTED
SECURITY_LICENSE_RELEASE_GATE=NOT_COMPLETE
MAIN_MERGE=NO
DEPLOY=NO
RUNTIME_SWITCH=NO
```

## 10. Documentation Gate

This Delta must stay synchronized with `README.md` and `docs/STRUCTURE.md` at meaningful Source checkpoints. Current checkpoint documents Source through `48b3d9d8... / CI #166`; later Source changes must advance this boundary before release/cutover approval.
