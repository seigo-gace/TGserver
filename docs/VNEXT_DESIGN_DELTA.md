# TGserver vNext — Design Delta

Status: ACTIVE DESIGN DELTA / IMPLEMENTATION IN_PROGRESS
Date: 2026-10-02 JST
Baseline: `docs/SPEC_v1.5.md` + `docs/DESIGN_DECISIONS.md` + current main `499d8077612a6acb6c34917f69ecb0ba77b5a2fe`
Target: `docs/VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md`
Branch: `feat/tgserver-vnext-capability-20261002`

## 1. Purpose

v1.5/currentを履歴消去で上書きせず、vNextで意図的に変えるArchitecture / Contract / Ownershipを記録する。

本Documentは実装完了記録ではない。Applied commitは各Delta実装後に追記する。

## 2. Delta Summary

| ID | v1.5/current | vNext Target | Reason/Evidence | Compatibility / Rollback |
|---|---|---|---|---|
| D-001 | ingest current codeはMeili先行、Telegram fire-and-forget | Durable Ledger + Telegram commit first + Index second | v1.5 KB-0004とcurrent `pipeline.ts`が不一致。Ghost index/未送達acceptedを防ぐ | `/ingest` compatibility adapter。old main untouched until cutover |
| D-002 | Receipt/Bloom/LRU中心のdedup | Durable idempotency key + request hash + operation ledger | Commercial API safe retry、duplicate callback、process restartに耐える | existing receipt importer/legacy adapter維持 |
| D-003 | 1 global token bucket | Provider→Bot→Group→Class→Tenant hierarchical scheduler | Multi Group/Botの効果を出し、1 destination 429を局所化 | current limiter behaviorをprovider fallback testで維持可能 |
| D-004 | static Project→Group mapping | Generic Route→Group Pool→Group→Topic Generation | Consumer非依存、Multi Group/Topic、unlimited growth | legacy registry importer。old mapを読める |
| D-005 | JSON registry + topic state | Durable Registry in Control Store | multi-worker concurrency、API-driven provisioning、recovery | JSONはbootstrap/import source。old runtime untouched |
| D-006 | one bot client | Bot slot/provider pool | failover、health、cooldown、capacity | Bot A/B isolated。current bot unchanged |
| D-007 | Hosted Bot API fixed behavior | Provider abstraction: Hosted + Local, optional MTProto audit | Telegram capability差をCoreから分離 | Hosted providerでcurrent相当動作 |
| D-008 | 19MiB chunk fixed | capability-driven direct or chunk-manifest | Local Bot API等で大きいdirect transferを活用し、Hosted fallback維持 | Manifest v1 read compatibility |
| D-009 | Manifest v1: topic/file size/chunk refs | Manifest v2: logical object/version/hash/encryption/layout/locator | integrity、generic object、replica、migration | v1 importer。existing Telegram objectsをbulk moveしない |
| D-010 | 1 user = 1 topic Consumer-specific storage service | generic tenant/namespace/route with N topic generations | TGserver汎用化。Consumer modelをCoreへ持ち込まない | legacy storage API adapter during migration |
| D-011 | single app storage group config | shared generic group pools + spare groups | throughput/failure isolation/unlimited growth | existing group config stays for old main |
| D-012 | manual/static topic lifecycle | API-driven provision/seal/rotate/drain/quarantine | API-first operation、operator負荷低減 | group creation itself remains external bootstrap |
| D-013 | Meili log index only | exact ID + metadata + Meili full text + deterministic rebuild | Object/Event unified search、recovery | current `logs` index can coexist until reindex cutover |
| D-014 | Redis mapping/locks can carry important runtime state | Redis only cache/lease/coordination | Redis lossでlogical identity/routingを失わない | current Redis keys preserved until legacy retirement |
| D-015 | delete per message + cached delete state | tombstone-first durable deletion + batch delete + restart-safe cleanup | user-visible atomic delete、recovery、batch efficiency | current delete semantics wrapped as legacy path |
| D-016 | no generic replica | policy-based replica/failover/self-heal | managed reliability、recovery | replica_count=0 reproduces single-copy behavior |
| D-017 | no L1/L2 object cache architecture | bounded RAM + NVMe rebuildable cache | download/search efficiency | cache can be disabled without correctness loss |
| D-018 | current API: `/health`, `/ingest`, `/ingest/bulk`, `/search`, `/internal/storage/*` | canonical `/v1` Native/Data/Control/Admin API | stable commercial API + clear ownership | old endpoints remain adapters until approved deprecation |
| D-019 | no generic tenant commercial provisioning | external sales plane calls generic TGserver Control API | first sales channel is external Application; TGserver does not own payment | channel-neutral API permits future sales channels |
| D-020 | no commercial product contract | monthly/annual flat-rate + unlimited storage entitlement | Master decision | usage telemetry not billing; operational limits separate |
| D-021 | source-specific ad hoc Telegram client | provider contract and capability matrix | library/API evolution isolation | current `node-telegram-bot-api` behind Hosted adapter |
| D-022 | limited operator visibility | OpenMetrics + health/ready/live/capabilities + human Telegram adapter | operations/API sales require measurable state | operator adapter optional, machine authority unchanged |
| D-023 | current code paths expose upstream categories via internal responses | versioned safe external error contract + correlation ID | public API must not leak internals/secrets | legacy internal adapter can preserve safe codes where needed |
| D-024 | no formal ambiguous provider ack state | `AMBIGUOUS_PROVIDER_ACK` + evidence-based reconcile | network timeout cannot prove non-delivery | no blind retry; old main unaffected |
| D-025 | no S3/WebDAV contract | compatibility adapters over Native Core | adoption from standard tools/SDKs | adapters optional; Native API remains authority |

## 3. Current Source Evidence

### D-001 Telegram-first gap

`src/ingest/pipeline.ts` currently:

1. creates `LogDocument`;
2. awaits `indexer.add()`;
3. resolves route;
4. schedules Telegram `batcher.add()` fire-and-forget;
5. returns `accepted` even for registered-routing failures handled as skip.

This conflicts with `DESIGN_DECISIONS.md` KB-2026-0004, which defines Telegram as first durable write and Meili second.

### D-003 single limiter

`src/telegram/ratelimiter.ts` owns one token count/queue and catches 429/retry_after. The good 429 behavior is retained, while resource hierarchy is added around it.

### D-008/D-009 current object transport

`src/telegram/bot-file-transport.ts` and `src/storage/chunk-manifest.ts` already provide:

- 19MiB chunks;
- ordered refs;
- upload rollback;
- size validation;
- restart-safe delete state;
- manifest-driven reconstruction.

vNext reuses these mechanics and adds generic object identity, checksum, provider locator, version and optional encryption.

### D-010 Consumer-specific topic mapping

`src/storage/user-storage.ts` explicitly enforces one Topic per user and keys Redis with a Consumer-specific prefix. The generic concurrency/ownership logic is retained; entity naming/model is not.

## 4. Public Source Reuse Delta

v1.5 mostly implements Telegram logic in-project. vNext changes reuse policy to use verified external components where they reduce implementation/maintenance cost.

### Direct candidates

- `tdlib/telegram-bot-api` — BSL-1.0 — Local Bot API sidecar.
- `yagop/node-telegram-bot-api` — MIT — Hosted/Local HTTP Bot API client candidate inside provider adapter.
- `tgdrive/teldrive` — MIT — exact file-level reusable Part candidate after compatibility review.
- `golang-design/tgstore` — MIT — exact file-level reusable object/concurrency Part candidate after compatibility review.
- `apache/opendal` — Apache-2.0 — capability/layer architecture and optional component candidate.

### Reference only by default

License metadata absent:

- `aahl/tgnas`
- `mostafa-binesh/TelegramS3`
- `realldz/tele-drive`
- `xxxsen/tgfile`
- prior-audited `hoangvu12/telegram-s3`

LGPL:

- `NonProjects/tgbox` — design/protocol reference by default.

No-License source code is not copied, vendored, ported, or used as an implementation dependency.

## 5. Authority Delta

### v1.5/current

```text
Telegram payload
JSON registry/state
Redis
Meili
Receipt files/cache
```

Authority roles overlap in places.

### vNext

```text
Telegram committed payload = physical durable payload authority
Control Store = logical identity / registry / ledger authority
Meili = derived search index
Redis = cache / lock / lease / coordination
L1/L2 = rebuildable cache
External Sales Plane = payment/subscription commercial authority
TGserver entitlement mirror = service activation authority
```

## 6. Compatibility Delta

During migration:

```text
legacy endpoints
  -> compatibility adapter
     -> vNext Core
```

Existing physical Telegram objects/messages are not moved just to make the schema look new.

Legacy object manifests remain readable. New writes use vNext manifest after cutover.

## 7. Rollback Contract

Before cutover:

- current main runtime unchanged;
- current main Bot unchanged;
- current main Group IDs unchanged;
- vNext Groups/Bots isolated;
- no production traffic routed to vNext.

After canary cutover, rollback conditions and dual-read/legacy adapter behavior must be tested before full switch.

No destructive rewrite of old Telegram history is part of vNext migration.

## 8. Applied Commit Tracking

Design commits are not implementation commits.

| Delta | Applied Source Commit | Verification | Status |
|---|---|---|---|
| D-001 | `2882598210f43001c9a777416369c5bb9b6106bf` | GitHub Actions `TGS CI` run #39 SUCCESS | PARTIAL — `VNextIngestCoordinator` implements Telegram commit before derived index; current `/ingest` is intentionally not wired yet |
| D-002 | `6ae1afd5c802548b08b16f03e50ee300cf099dd4` | GitHub Actions `TGS CI` run #50 SUCCESS | PARTIAL — Operation Ledger, canonical request hash, idempotency conflict, PostgreSQL schema/adapter and recoverable-state query implemented; concrete DB client/runtime wiring pending |
| D-024 | `6ae1afd5c802548b08b16f03e50ee300cf099dd4` | GitHub Actions `TGS CI` run #50 SUCCESS | PARTIAL — ambiguous state, no-blind-retry and evidence-based reconciliation core implemented; concrete Telegram evidence resolver/runtime scheduling pending |
| D-003..D-023 except D-024, D-025 | PENDING | PENDING | NOT_IMPLEMENTED |

Implementation files in the correctness/reconciliation slices:

- `src/control/operation-ledger.ts`
- `src/control/postgres-operation-ledger.ts`
- `src/control/operation-ledger.test.ts`
- `src/control/postgres-operation-ledger.test.ts`
- `src/ingest/hash.ts`
- `src/ingest/vnext-pipeline.ts`
- `src/ingest/vnext-pipeline.test.ts`
- `src/reconcile/operation-reconciler.ts`
- `src/reconcile/operation-reconciler.test.ts`
- `migrations/0001_vnext_operation_ledger.sql`

`OperationReconciler` only changes uncertain operations when the Provider evidence resolver returns explicit `COMMITTED` or `NOT_COMMITTED` evidence. `UNKNOWN` evidence and resolver errors do not mutate the uncertain durable state. Concurrent worker state changes are treated as CAS races rather than overwritten.

The implementation deliberately does not alter current main/runtime, current Bot/Group resources, or the legacy HTTP route wiring.

## 9. Documentation Gate

This Delta exists because vNext intentionally changes architecture relative to v1.5. It must remain linked from README/DOC_INDEX/STRUCTURE while the vNext branch is active.
