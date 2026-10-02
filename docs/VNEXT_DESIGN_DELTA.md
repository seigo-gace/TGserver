# TGserver vNext — Design Delta

Status: ACTIVE DESIGN DELTA / IMPLEMENTATION IN_PROGRESS
Date: 2026-10-02 JST
Baseline: `docs/SPEC_v1.5.md` + `docs/DESIGN_DECISIONS.md` + current main `499d8077612a6acb6c34917f69ecb0ba77b5a2fe`
Target: `docs/VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md`
Branch: `feat/tgserver-vnext-capability-20261002`

## 1. Purpose

v1.5/currentを履歴消去で上書きせず、vNextで意図的に変えるArchitecture / Contract / Ownershipを記録する。

本Documentは実装完了記録ではない。Applied commitとVerificationは実Source/Testで確認できた範囲だけを追記する。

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

vNext `src/ingest/vnext-pipeline.ts` implements Telegram/provider commit before derived index but is intentionally not wired to Legacy `/ingest` yet.

### D-003 single limiter

`src/telegram/ratelimiter.ts` owns one token count/queue and catches 429/retry_after. The good 429 behavior is retained, while resource hierarchy is added around it.

`src/routing/group-placement.ts` now adds measured Group selection without embedding guessed weights/thresholds. Full Provider→Bot→Group→Class→Tenant scheduler is still pending.

### D-004 / D-005 durable routing registry

`migrations/0003_vnext_routing_registry.sql` and `src/registry/postgres-routing-registry.ts` implement durable Group Pool / Group / Route / Topic Generation state. Successor generation reservation is idempotent and competing reservations are serialized by PostgreSQL state/lock behavior. Activation seals the old generation and makes the successor active.

Real PostgreSQL integration tests now validate reserve/replay/competing reservation/activation/seal/thread mismatch behavior.

### D-006 / D-007 provider/bot pool foundation

`migrations/0005_vnext_provider_bot_registry.sql` plus `src/providers/{provider-registry,postgres-provider-registry}.ts` implement:

- Provider mode (`HOSTED_BOT_API` / `LOCAL_BOT_API`) as durable capability identity;
- versioned capability facts with CAS revision;
- Provider and Bot lifecycle activation gates;
- raw Token非保持、opaque `credential_ref`のみ保存;
- Group↔Bot Slot many-to-many assignment;
- cooldown / last healthy / error evidence;
- eligible Bot Slot lookup excluding inactive/cooldown resources.

Concrete Hosted/Local runtime provider selection is not wired yet.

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

### D-012 durable Topic provisioning

`migrations/0004_vnext_topic_provision_attempts.sql`, `postgres-topic-provisioning-journal.ts`, and `topic-provisioner.ts` add a durable external-side-effect protocol:

1. reserve successor generation;
2. snapshot Provider/Bot/Chat/Topic create target before Telegram I/O;
3. create only when the caller owns the create claim;
4. persist exact thread ID;
5. activate generation;
6. mark journal activated.

Explicit `NOT_COMMITTED` can be retried. Unknown/ambiguous outcomes cannot be blindly recreated. If Telegram creation succeeds but DB activation fails, a later attempt reuses the stored thread ID and retries activation only.

### D-018 default-off runtime gate foundation

`src/runtime/vnext-runtime.ts` introduces an isolated lifecycle gate. Default state is disabled and does not construct components. Current supported profile is explicit `isolated`; Legacy HTTP routes remain untouched. This is not the canonical `/v1` API and not production wiring.

## 4. Public Source Reuse Delta

v1.5 mostly implements Telegram logic in-project. vNext changes reuse policy to use verified external components where they reduce implementation/maintenance cost.

### Direct candidates

- `tdlib/telegram-bot-api` — BSL-1.0 — Local Bot API sidecar.
- `yagop/node-telegram-bot-api` — MIT — Hosted/Local HTTP Bot API client candidate inside provider adapter.
- `tgdrive/teldrive` — MIT — exact file-level reusable Part candidate after compatibility review.
- `golang-design/tgstore` — MIT — exact file-level reusable object/concurrency Part candidate after review.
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

Current `tgs_groups.provider_id` / `bot_slot_id` remain present as compatibility/bootstrap fields while the new many-to-many Provider/Bot Pool registry is developed. Runtime authority is not switched merely because the new tables exist.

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

Design commits are not implementation commits. `verified boundary` means the feature is confirmed present at that exact Source SHA even when the earlier introducing commit is not restated here.

| Delta | Applied Source Commit / Verified Boundary | Verification | Status |
|---|---|---|---|
| D-001 | `2882598210f43001c9a777416369c5bb9b6106bf` | TGS CI #39 SUCCESS | PARTIAL — `VNextIngestCoordinator` enforces Telegram commit before derived index; current `/ingest` intentionally not wired |
| D-002 | `6ae1afd5c802548b08b16f03e50ee300cf099dd4` | TGS CI #50 SUCCESS | PARTIAL — durable Ledger/idempotency/PostgreSQL adapter/recovery query implemented; production DB driver/runtime wiring pending |
| D-003 | `6aa9d26a488c590e7f0c8c078fa7a83d3bc8243c` | TGS CI #78 SUCCESS, revalidated #80 | PARTIAL — measured Group Placement implemented; full hierarchical scheduler pending |
| D-004 | `2ee918ec0720385452c24603ee9d9b5c8d1fc68f` verified boundary + `791ef50db52351501bc551b2b039ffb370a93fcf` integration verification | old HEAD CI #76 SUCCESS; real PostgreSQL CI #77 SUCCESS | PARTIAL — durable Route/Group Pool/Group/Topic Generation exists and real DB semantics verified; runtime resolver wiring pending |
| D-005 | `2ee918ec0720385452c24603ee9d9b5c8d1fc68f` verified boundary + `791ef50db52351501bc551b2b039ffb370a93fcf` | real PostgreSQL CI #77 SUCCESS | PARTIAL — durable routing + provisioning registry exists; production migration runner/driver pending |
| D-006 | `ab6b48d7fc98e936082c228ed98377c774d01501` | TGS CI #79 SUCCESS, real PostgreSQL integration PASS | PARTIAL — Provider/Bot/Group assignment registry + cooldown implemented; runtime bot scheduler/failover pending |
| D-007 | `ab6b48d7fc98e936082c228ed98377c774d01501` | TGS CI #79 SUCCESS | PARTIAL — capability/versioned Provider modes modeled; concrete Hosted/Local provider runtime pending |
| D-012 | `791ef50db52351501bc551b2b039ffb370a93fcf` | TGS CI #77 SUCCESS + real PostgreSQL | PARTIAL — crash-safe Topic Provisioner and journal implemented; external API and real Telegram Topic E2E pending |
| D-018 | `e6273fd3270a2293cb4a23fb191212511d558893` | TGS CI #80 SUCCESS | PARTIAL — default-off isolated runtime lifecycle gate implemented; canonical `/v1` HTTP API not implemented |
| D-022 | `e6273fd3270a2293cb4a23fb191212511d558893` | TGS CI #80 SUCCESS | PARTIAL — injected readiness contract exists; OpenMetrics/live/capabilities/admin surfaces pending |
| D-024 | `6ae1afd5c802548b08b16f03e50ee300cf099dd4` + `791ef50db52351501bc551b2b039ffb370a93fcf` | TGS CI #50 / #77 SUCCESS | PARTIAL — no-blind-retry/evidence reconciliation plus Topic create ambiguity barrier implemented; concrete Telegram evidence runtime/E2E pending |
| Other deltas | PENDING | PENDING | NOT_IMPLEMENTED or design-only |

Current implemented vNext foundation files include:

- `src/control/operation-ledger.ts`
- `src/control/postgres-operation-ledger.ts`
- `src/ingest/vnext-pipeline.ts`
- `src/providers/provider-receipt-store.ts`
- `src/providers/postgres-provider-receipt-store.ts`
- `src/providers/provider-registry.ts`
- `src/providers/postgres-provider-registry.ts`
- `src/providers/telegram/hosted-event-committer.ts`
- `src/reconcile/operation-reconciler.ts`
- `src/reconcile/receipt-evidence-resolver.ts`
- `src/reconcile/reconciliation-worker.ts`
- `src/registry/postgres-routing-registry.ts`
- `src/registry/topic-provisioning-journal.ts`
- `src/registry/postgres-topic-provisioning-journal.ts`
- `src/registry/topic-provisioner.ts`
- `src/routing/group-placement.ts`
- `src/runtime/vnext-runtime.ts`
- `migrations/0001_vnext_operation_ledger.sql`
- `migrations/0002_vnext_provider_receipts.sql`
- `migrations/0003_vnext_routing_registry.sql`
- `migrations/0004_vnext_topic_provision_attempts.sql`
- `migrations/0005_vnext_provider_bot_registry.sql`

The implementation deliberately does not alter current main/runtime, current Bot/Group resources, or the Legacy HTTP route wiring.

## 9. Verification Boundary after 2026-10-02 continuation

Latest verified Source before this Documentation update:

`e6273fd3270a2293cb4a23fb191212511d558893`

`TGS CI` run #80: SUCCESS.

Verified:

```text
BUILD=PASS
UNIT_CONTRACT_REGRESSION=PASS
REAL_POSTGRES_INTEGRATION=PASS
ROUTING_CONCURRENCY=PASS
TOPIC_PROVISION_DURABILITY=PASS
GROUP_PLACEMENT=PASS
PROVIDER_BOT_REGISTRY=PASS
VNEXT_RUNTIME_GATE=PASS
```

Not verified / not implemented:

```text
PRODUCTION_POSTGRES_DRIVER=NOT_IMPLEMENTED
PRODUCTION_MIGRATION_EXECUTION=NOT_EXECUTED
PROVIDER_BOT_RUNTIME_DISPATCH=NOT_IMPLEMENTED
VNEXT_HTTP_V1=NOT_IMPLEMENTED
REAL_TELEGRAM_VNEXT_E2E=NOT_EXECUTED
BENCHMARK=NOT_EXECUTED
MAIN_MERGE=NO
DEPLOY=NO
RUNTIME_SWITCH=NO
```

## 10. Documentation Gate

This Delta exists because vNext intentionally changes architecture relative to v1.5. It must remain linked from README/DOC_INDEX/STRUCTURE while the vNext branch is active.
