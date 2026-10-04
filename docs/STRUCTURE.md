# TGS — STRUCTURE（Current構成・Navigation Authority）

> Current source treeと主要責務を示す。Design履歴は`SPEC_v1.5.md` / `DESIGN_DECISIONS.md`、vNext Targetは`VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md`、差分・適用状況は`VNEXT_DESIGN_DELTA.md`を正とする。

## 1. Currentディレクトリ構造

```text
tgs/
├── README.md
├── PROJECT_INDEX.md
├── AGENT.md / AGENTS.md
├── docs/
│   ├── STRUCTURE.md
│   ├── DOC_INDEX.md
│   ├── DESIGN_DECISIONS.md
│   ├── WORK_REPORT.md
│   ├── SPEC_v1.5.md
│   ├── VNEXT_TELEGRAM_CAPABILITY_AUDIT_2026-10-02.md
│   ├── VNEXT_ARCHITECTURE_BASELINE.md
│   ├── VNEXT_PUBLIC_REFERENCE_SURVEY_2026-10-02.md
│   ├── VNEXT_COMMERCIAL_API_BASELINE.md
│   ├── VNEXT_BOOTSTRAP_TOPOLOGY.md
│   ├── VNEXT_CREDENTIAL_RUNTIME_WIRING.md
│   ├── VNEXT_SALES_CONTROL_PLANE_CONTRACT.md
│   ├── VNEXT_DECISION_LOG_2026-10-02.md
│   ├── VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md
│   └── VNEXT_DESIGN_DELTA.md
├── migrations/
│   ├── 0001_vnext_operation_ledger.sql
│   ├── 0002_vnext_provider_receipts.sql
│   ├── 0003_vnext_routing_registry.sql
│   ├── 0004_vnext_topic_provision_attempts.sql
│   ├── 0005_vnext_provider_bot_registry.sql
│   ├── 0006_vnext_group_catalog.sql
│   ├── 0007_vnext_tenant_control.sql
│   ├── 0008_vnext_api_credentials.sql
│   ├── 0009_vnext_object_store.sql
│   ├── 0010_vnext_object_chunk_attempts.sql
│   ├── 0011_vnext_object_replicas.sql
│   ├── 0012_vnext_object_delete_attempts.sql
│   └── 0013_vnext_object_route_bindings.sql
├── src/
│   ├── api/
│   │   ├── server.ts                         # Legacy/current HTTP entry
│   │   ├── v1-events.ts                      # canonical Event API source boundary
│   │   ├── v1-objects.ts                     # canonical Native Object Data API source boundary
│   │   ├── v1-search.ts                      # canonical Search API source boundary
│   │   └── v1-control.ts                     # generic Control API source boundary
│   ├── control/
│   │   ├── operation-ledger.ts
│   │   ├── postgres-operation-ledger.ts
│   │   └── vnext-migration-runner.ts
│   ├── providers/
│   │   ├── api-credential-service.ts
│   │   ├── credential-resolver.ts
│   │   ├── provider-errors.ts
│   │   ├── provider-receipt-store.ts
│   │   ├── postgres-provider-receipt-store.ts
│   │   ├── provider-registry.ts
│   │   ├── postgres-provider-registry.ts
│   │   ├── postgres-locator-bot-slot-resolver.ts
│   │   └── telegram/
│   │       ├── hosted-bot-api-sender-factory.ts
│   │       ├── hosted-bot-sender-resolver.ts
│   │       ├── hosted-event-committer.ts
│   │       ├── hosted-forum-topic-creator.ts
│   │       ├── hosted-object-transport.ts
│   │       ├── hosted-object-transport-resolver.ts
│   │       ├── object-locator-transport-resolver.ts
│   │       ├── provider-pool-event-committer.ts
│   │       └── provider-pool-object-dispatcher.ts
│   ├── registry/
│   │   ├── postgres-group-catalog.ts
│   │   ├── postgres-routing-registry.ts
│   │   ├── postgres-topic-provisioning-journal.ts
│   │   ├── route-provisioning.ts
│   │   ├── tenant-control-registry.ts
│   │   ├── topic-provisioning-journal.ts
│   │   └── topic-provisioner.ts
│   ├── routing/
│   │   ├── group-placement.ts
│   │   └── postgres-route-resolver.ts
│   ├── scheduler/
│   │   ├── bot-selection.ts
│   │   ├── dispatch-planner.ts
│   │   ├── hierarchical-admission.ts
│   │   ├── operation-class.ts
│   │   └── work-queue.ts
│   ├── reconcile/
│   │   ├── operation-reconciler.ts
│   │   ├── receipt-evidence-resolver.ts
│   │   └── reconciliation-worker.ts
│   ├── ingest/
│   │   ├── legacy/current modules ...
│   │   ├── vnext-event.ts
│   │   ├── vnext-indexer.ts
│   │   ├── vnext-pipeline.ts
│   │   └── vnext-search.ts
│   ├── storage/
│   │   ├── legacy/current registry/chunk/user-storage ...
│   │   ├── postgres-object-store.ts
│   │   ├── postgres-object-chunk-journal.ts
│   │   ├── postgres-object-delete-journal.ts
│   │   ├── postgres-object-delete-lifecycle.ts
│   │   ├── postgres-object-replica-store.ts
│   │   ├── postgres-object-replica-read-store.ts
│   │   ├── postgres-object-route-binding-store.ts
│   │   ├── vnext-object-manifest.ts
│   │   └── vnext-object-transport-plan.ts
│   ├── runtime/
│   │   ├── vnext-runtime.ts
│   │   ├── vnext-native-object-runtime.ts
│   │   ├── vnext-object-write-coordinator.ts
│   │   ├── vnext-object-read-coordinator.ts
│   │   ├── vnext-object-delete-coordinator.ts
│   │   └── vnext-resilient-object-reader.ts
│   ├── cache/
│   │   ├── cache.ts                          # Legacy/current Redis cache
│   │   └── vnext-object-cache.ts             # rebuildable L1/L2 Object cache foundation
│   └── telegram/                             # Legacy/current Telegram client lane
├── collector/
├── clients/
├── scripts/
├── storage-registry.json
├── .tgs-state/
├── docker-compose.yml
├── Dockerfile
├── .env.example
├── tsconfig.json
└── package.json
```

各vNext moduleには対応するUnit/Contract Testを配置し、Routing/Group/Object/Replicaはephemeral PostgreSQL 16 integration gateを持つ。Build output、`node_modules`、runtime log/cache、Secret実値はNavigation treeへ含めない。

## 2. Current依存方向

### Legacy/current lane

```text
api/server
  -> ingest/pipeline
     -> sanitizer / receipts / classifier / router / batcher / indexer
     -> telegram/ratelimiter -> telegram/client

api/server
  -> storage/user-storage
     -> telegram/bot-file-transport
     -> Redis
```

Legacy/current laneはvNext Branchの実装中も本番互換のため残す。現行`src/api/server.ts`、`/ingest`、internal storage route、current Bot/Group、current Docker runtimeはvNext Coreへまだ切り替えていない。

### vNext Correctness / Event

```text
api/v1-events
  -> credential authenticator
  -> runtime ingest contract

runtime/vnext-runtime
  -> ingest/vnext-pipeline
  -> reconciliation worker
  -> Native Object runtime

ingest/vnext-pipeline
  -> control/operation-ledger
  -> routing/postgres-route-resolver contract
  -> Provider Pool event committer
  -> derived index writer
control/postgres-operation-ledger
  -> generic SqlExecutor
reconcile/*
  -> durable ledger + provider evidence
```

Telegram/provider commitをLedgerへ確定してからDerived Indexを書く。`DELIVERING`/ambiguous outcomeはblind retryせずevidence-based reconcileへ送る。

### vNext Durable Routing / Provisioning / Control

```text
registry/postgres-routing-registry
  -> migrations/0003
registry/postgres-group-catalog
  -> migrations/0003 + 0006
registry/postgres-topic-provisioning-journal
  -> migrations/0004
registry/tenant-control-registry
  -> migrations/0007
providers/api-credential-service
  -> migrations/0008
registry/topic-provisioner
  -> Routing Registry + Provision Journal + ForumTopicCreator
```

`PostgresGroupCatalog`はstable `group_key`、Telegram `chat_id` unique identity、Pool/Group idempotent registration、explicit activationを担当する。7 Groupの用途からCoreへ勝手なPool Keyを埋め込まない。

Topic Provisioningは外部Telegram副作用を前提に、作成前IntentをDurable Journalへ保存する。`NOT_COMMITTED`だけ再作成可能で、結果不明はblind retryしない。

### vNext Provider/Bot / Scheduler

```text
routing/group-placement
scheduler/bot-selection
scheduler/hierarchical-admission
scheduler/work-queue
providers/postgres-provider-registry
providers/telegram/provider-pool-event-committer
providers/telegram/provider-pool-object-dispatcher
```

Group/Bot Placementは固定weight/thresholdを持たない。Provider/Bot health、write allowed、cooldown、measurement presenceをhard exclusionし、score/budgetはBenchmark/Policy側から注入する。

Write時はactive Groupへ割当済みeligible Botを動的選択する。一方、既存Object read/deleteでは`postgres-locator-bot-slot-resolver`がdurable Locatorに保存された元Provider/Botを解決し、ACTIVE/DRAINING resourceだけを使う。別Botへ勝手に置換しない。

### vNext Credential Runtime Boundary

```text
providers/credential-resolver
  -> allow-listed opaque credential_ref
providers/telegram/hosted-bot-sender-resolver
providers/telegram/hosted-object-transport-resolver
  -> credential resolver
  -> final Telegram transport factory
```

Raw Bot TokenはRegistry/Source/Notion/Logへ保存しない。実SecretはVPS側に隔離し、Repositoryは許可済みlogical credential referenceだけを扱う。

### vNext Native Object path

```text
api/v1-objects
  -> VNextNativeObjectRuntime
     -> postgres-object-store
     -> generic Object route-key resolver
     -> postgres-object-route-binding-store
     -> vnext-object-write-coordinator
        -> Operation Ledger
        -> Route Resolver
        -> Provider Pool Object Dispatcher
        -> Object Chunk Attempt Journal
        -> Hosted Object Transport
        -> Object Store commit
     -> read path
        -> primary vnext-object-read-coordinator
        -> object-locator-transport-resolver
        -> verified HEALTHY replica failover
     -> vnext-object-delete-coordinator
        -> Object Delete Journal
        -> Object Delete Lifecycle
        -> locator transport resolver
```

Physical Telegram Chunkは全Chunkのcommit evidenceとmetadata整合が成立するまでlogical current versionにならない。Upload/Deleteの結果不明時はJournalを介しblind repeatを禁止する。

Object→Routeは`migrations/0013`でdurable化する。Caller/Consumer modelから物理Group/Topic/Botを直接指定させない。

ReplicaはPrimary Telegram messageを再利用できない。HEALTHY Replica readはcanonical chunk bytes/hashとwhole-object hashを再検証した場合だけ返す。Replica physical copy/repair workerはまだ未実装。

### vNext Cache

```text
cache/vnext-object-cache
  -> L1 in-memory LRU
  -> L2 filesystem/NVMe compatible rebuildable cache
  -> bounded ordered read helper
```

CacheはAuthorityではない。Hash不一致Entryは破棄し、cache lossから再構築できる。

## 3. Current責務

| Module | Current責務 | External dependency/state |
|---|---|---|
| `control/operation-ledger` | operation state / idempotency / locator / recovery contract | pure domain |
| `control/postgres-operation-ledger` | durable Ledger adapter / CAS transition | generic SQL executor |
| `control/vnext-migration-runner` | advisory-lock/checksum/rollback migration protocol | SQL session factory |
| `ingest/vnext-pipeline` | Telegram-first Event correctness | Ledger + route/commit/index contracts |
| `providers/credential-resolver` | allow-listed opaque Credential Ref解決 | injected secret source |
| `providers/postgres-provider-registry` | Provider/Bot/Group assignment + capability/cooldown | PostgreSQL target |
| `providers/postgres-locator-bot-slot-resolver` | historical Locatorのexact Provider/Bot read/delete解決 | PostgreSQL target |
| `providers/telegram/hosted-object-transport` | Hosted object upload/download/delete | Telegram Bot API |
| `providers/telegram/provider-pool-object-dispatcher` | exact Group内Object write Bot選択/admission | Provider Registry + scheduler |
| `providers/telegram/object-locator-transport-resolver` | stored Locator→exact original Bot transport | locator slot resolver + credential transport |
| `registry/postgres-group-catalog` | stable Group key / Pool-Group lifecycle | PostgreSQL target |
| `registry/postgres-routing-registry` | Route/Pool/Group/Topic Generation state | PostgreSQL target |
| `registry/topic-provisioner` | crash-safe Telegram Topic provisioning | Registry + Journal + creator |
| `registry/tenant-control-registry` | Tenant/Namespace/Entitlement/Route control lifecycle | PostgreSQL target |
| `routing/group-placement` | measured Group selection | injected measurements/scorer |
| `routing/postgres-route-resolver` | logical Route→active physical destination | Routing Registry |
| `scheduler/*` | measured Bot selection / admission / starvation-resistant queue | injected policy/measurement |
| `storage/postgres-object-store` | durable Object/Version/Chunk metadata + atomic visibility | PostgreSQL target |
| `storage/postgres-object-chunk-journal` | crash-safe physical upload attempt evidence | PostgreSQL target |
| `storage/postgres-object-delete-*` | crash-safe delete evidence + tombstone/finalize | PostgreSQL target |
| `storage/postgres-object-replica-store` | replica integrity lifecycle | PostgreSQL target |
| `storage/postgres-object-replica-read-store` | HEALTHY replica read view | PostgreSQL target |
| `storage/postgres-object-route-binding-store` | durable logical Object→Route | PostgreSQL target |
| `runtime/vnext-object-write-coordinator` | Object upload→metadata commit correctness | route/provider/journal/store |
| `runtime/vnext-object-read-coordinator` | primary verified read/range | store + transport + cache |
| `runtime/vnext-resilient-object-reader` | primary-first verified replica failover | primary + replica read path |
| `runtime/vnext-object-delete-coordinator` | physical delete→logical finalize | ledger/journal/lifecycle |
| `runtime/vnext-native-object-runtime` | register/write/read/delete unified logical boundary | Object components |
| `runtime/vnext-runtime` | default-off isolated Event/Object lifecycle gate | injected components |
| `api/v1-events` | scoped canonical Event HTTP contract | credential + gated runtime |
| `api/v1-objects` | scoped Native Object HTTP contract | credential + Object runtime |
| `api/v1-search` | scoped Search HTTP contract | credential + search service |
| `api/v1-control` | generic Control lifecycle HTTP contract | external authorizer + control services |
| `api/server` | Legacy/current Express entry | current runtime modules |

## 4. Current Sourceとv1.5 Designの既知差分

`DESIGN_DECISIONS.md` KB-2026-0004は`Telegram First, Meili Second`をBaselineとしている。

Legacy `src/ingest/pipeline.ts`はMeiliを先に更新し、Telegram deliveryがfire-and-forgetである。vNext `src/ingest/vnext-pipeline.ts`はTelegram/provider commitをLedgerへ確定してからDerived Indexを書くが、Legacy `/ingest`はまだ切替えていないためCurrent Runtime差分は解消済み扱いにしない。

vNext SourceではDurable Routing、Tenant/Namespace/Entitlement、API Credential、Native Event/Search/Object API、Hosted Object transport、Object write/read/delete coordinator、Replica integrity/read failoverまで実装済み。Production PostgreSQL concrete pool、actual Control Store bootstrap、HTTP mount、real Telegram Event/Object E2Eは未完。

正式修正Targetと進捗は`VNEXT_DESIGN_DELTA.md`を正とする。

## 5. vNext Branch Document Authority

Branch: `feat/tgserver-vnext-capability-20261002`

読み順:

```text
README.md
 -> docs/STRUCTURE.md
 -> docs/SPEC_v1.5.md / docs/DESIGN_DECISIONS.md
 -> docs/VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md
 -> docs/VNEXT_DESIGN_DELTA.md
 -> task-specific vNext document
 -> target source / direct dependencies / tests
```

Supporting Documents:

- `VNEXT_TELEGRAM_CAPABILITY_AUDIT_2026-10-02.md` — Telegram facts/current gap
- `VNEXT_ARCHITECTURE_BASELINE.md` — 初期DRAFT / Design history
- `VNEXT_PUBLIC_REFERENCE_SURVEY_2026-10-02.md` — public prior-art survey
- `VNEXT_COMMERCIAL_API_BASELINE.md` — commercial generic API baseline
- `VNEXT_BOOTSTRAP_TOPOLOGY.md` — 7 Group / 2 Bot bootstrap evidence
- `VNEXT_CREDENTIAL_RUNTIME_WIRING.md` — opaque Credential / Secret boundary
- `VNEXT_SALES_CONTROL_PLANE_CONTRACT.md` — external sales/control-plane boundary
- `VNEXT_DECISION_LOG_2026-10-02.md` — append-only decisions

## 6. Current implemented vNext navigation

```text
migrations/0001..0013
src/api/v1-{events,objects,search,control}.ts
src/control/{operation-ledger,postgres-operation-ledger,vnext-migration-runner}.ts
src/ingest/vnext-*.ts
src/providers/* + src/providers/telegram/*
src/reconcile/*
src/registry/*
src/routing/*
src/scheduler/*
src/storage/postgres-object-*.ts
src/storage/vnext-object-*.ts
src/runtime/vnext-*.ts
src/cache/vnext-object-cache.ts
```

Pending major physical/composition areas:

```text
production PostgreSQL concrete Pool/client
Production migration execution/rollback rehearsal
actual vNext Control Store bootstrap/activation
Production guarded HTTP /v1 mount
Local Bot API concrete provider
real Telegram Event/Object E2E + failure/recovery drill
Replica physical copy/repair/self-heal worker
concrete Redis/NVMe cache composition
reindex/restore
S3/WebDAV adapters
observability/operator surface
benchmark-derived production policy
Security/License/Handover/Cutover
```

未実装Directoryを空で量産しない。server-coreのReuse/Module条件を満たす単位だけ物理分離する。

## 7. External Component Boundary

外部SourceのCode再利用前にLicense/Version/Exact SHA/File/Integration mode/Security/Compatibilityを確認する。License不明/No-License SourceはDesign比較だけに使い、Code copy/vendor/portしない。

Direct/optional candidates:

- official `tdlib/telegram-bot-api` — BSL-1.0
- `yagop/node-telegram-bot-api` — MIT
- `tgdrive/teldrive` — MIT、file-level review後のみ
- `golang-design/tgstore` — MIT、file-level review後のみ
- `apache/opendal` — Apache-2.0、pattern/optional component

## 8. Runtime / Deployment Boundary

- Current main/runtimeはvNext Branch開発中に変更しない。
- vNext Production常駐TargetもDocker Composeを標準とする。
- Initial vNext Provider/Group/Botはcurrentと隔離する。
- Runtime値は実測なしにcarry-forwardしない。
- Deploy / Runtime switch / Secret change / Provider resource mutationはMaster承認境界。
- `runtime/vnext-runtime.ts`はdefault OFFのSource GateでありProduction接続完了を意味しない。
- production PostgreSQL pool、migration execution、HTTP mount、actual Control Store activationは別Gate。
- vNext Bot 2個とForum Group 7個は隔離Resourceとして作成・14/14 binding verification済みだが、Control Store登録/route activation/production traffic切替は未実行。

## 9. Verification

Latest verified Source implementation boundary:

`48b3d9d8b397413e483cd71baeef1e2ea090727f`

GitHub Actions `TGS CI` run #166: **SUCCESS**。

```text
NPM_CI=PASS
BUILD=PASS
UNIT_CONTRACT_REGRESSION=PASS
REAL_POSTGRES_INTEGRATION=PASS
ROUTING_GROUP_OBJECT_REPLICA_INTEGRATION=PASS
NATIVE_OBJECT_RUNTIME=PASS
OBJECT_WRITE_READ_DELETE_COORDINATORS=PASS
HISTORICAL_LOCATOR_TRANSPORT_RESOLUTION=PASS
VERIFIED_REPLICA_READ_FAILOVER=PASS
VNEXT_RUNTIME_GATE_EVENT_AND_OBJECT=PASS
TELEGRAM_BOOTSTRAP_BINDINGS=14/14 PASS (external read-only verification)
```

Not yet verified/executed:

```text
PRODUCTION_POSTGRES_POOL=NOT_IMPLEMENTED
PRODUCTION_MIGRATION_EXECUTION=NOT_EXECUTED
VNEXT_GROUP_REGISTRY_POPULATION=NOT_EXECUTED
VNEXT_ROUTE_ACTIVATION=NOT_EXECUTED
PRODUCTION_HTTP_V1_MOUNT=NOT_EXECUTED
REAL_TELEGRAM_VNEXT_EVENT_OBJECT_E2E=NOT_EXECUTED
REPLICA_PHYSICAL_COPY_REPAIR=NOT_IMPLEMENTED
BENCHMARK=NOT_EXECUTED
DEPLOY=NO
RUNTIME_SWITCH=NO
MAIN_MERGE=NO
```

## 10. Documentation Gate

```text
README_UPDATE_REQUIRED=NO_AT_THIS_CHECKPOINT
PROJECT_TREE_UPDATE_REQUIRED=NO_AT_THIS_CHECKPOINT
DESIGN_DELTA_REQUIRED=YES_UNTIL_FINAL_DOC_COMMIT
SYSTEM_DOCUMENT_REQUIRED=SATISFIED_BY_CURRENT_VNEXT_DESIGN_SET
```

Current Source navigationとTarget Designを混在させず、Current / Baseline / Delta / Target / Implemented Sliceを別Authorityとして追跡する。
