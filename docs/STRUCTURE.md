# TGS — STRUCTURE（Current構成・Navigation Authority）

> Current source treeと主要責務を示す。Design履歴は`SPEC_v1.5.md` / `DESIGN_DECISIONS.md`、vNext Targetは`VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md`、差分・適用状況は`VNEXT_DESIGN_DELTA.md`を正とする。

## 1. Currentディレクトリ構造

```text
tgs/
├── README.md
├── PROJECT_INDEX.md
├── AGENT.md
├── AGENTS.md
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
│   ├── VNEXT_SALES_CONTROL_PLANE_CONTRACT.md
│   ├── VNEXT_DECISION_LOG_2026-10-02.md
│   ├── VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md
│   ├── VNEXT_DESIGN_DELTA.md
│   ├── runbooks/
│   └── raw/
├── migrations/
│   ├── 0001_vnext_operation_ledger.sql
│   ├── 0002_vnext_provider_receipts.sql
│   ├── 0003_vnext_routing_registry.sql
│   ├── 0004_vnext_topic_provision_attempts.sql
│   └── 0005_vnext_provider_bot_registry.sql
├── src/
│   ├── types.ts
│   ├── config.ts
│   ├── control/
│   │   ├── operation-ledger.ts
│   │   ├── operation-ledger.test.ts
│   │   ├── postgres-operation-ledger.ts
│   │   └── postgres-operation-ledger.test.ts
│   ├── providers/
│   │   ├── provider-errors.ts
│   │   ├── provider-receipt-store.ts
│   │   ├── postgres-provider-receipt-store.ts
│   │   ├── postgres-provider-receipt-store.test.ts
│   │   ├── provider-registry.ts
│   │   ├── postgres-provider-registry.ts
│   │   ├── postgres-provider-registry.test.ts
│   │   └── telegram/
│   │       ├── hosted-event-committer.ts
│   │       └── hosted-event-committer.test.ts
│   ├── registry/
│   │   ├── postgres-routing-registry.ts
│   │   ├── postgres-routing-registry.test.ts
│   │   ├── postgres-routing-registry.integration.test.ts
│   │   ├── topic-provisioning-journal.ts
│   │   ├── postgres-topic-provisioning-journal.ts
│   │   ├── postgres-topic-provisioning-journal.test.ts
│   │   ├── topic-provisioner.ts
│   │   └── topic-provisioner.test.ts
│   ├── routing/
│   │   ├── group-placement.ts
│   │   └── group-placement.test.ts
│   ├── reconcile/
│   │   ├── operation-reconciler.ts
│   │   ├── operation-reconciler.test.ts
│   │   ├── receipt-evidence-resolver.ts
│   │   ├── receipt-evidence-resolver.test.ts
│   │   ├── reconciliation-worker.ts
│   │   └── reconciliation-worker.test.ts
│   ├── runtime/
│   │   ├── vnext-runtime.ts
│   │   └── vnext-runtime.test.ts
│   ├── perf/
│   │   └── perf.ts
│   ├── cache/
│   │   └── cache.ts
│   ├── telegram/
│   │   ├── client.ts
│   │   ├── ratelimiter.ts
│   │   └── bot-file-transport.ts
│   ├── ingest/
│   │   ├── sanitizer.ts
│   │   ├── hash.ts
│   │   ├── receipts.ts
│   │   ├── classifier.ts
│   │   ├── router.ts
│   │   ├── batcher.ts
│   │   ├── indexer.ts
│   │   ├── pipeline.ts
│   │   ├── vnext-pipeline.ts
│   │   └── vnext-pipeline.test.ts
│   ├── storage/
│   │   ├── registry.ts
│   │   ├── registry-config.test.ts
│   │   ├── chunk-manifest.ts
│   │   ├── user-storage.ts
│   │   ├── user-storage.test.ts
│   │   └── delete-idempotency.test.ts
│   └── api/
│       └── server.ts
├── collector/
│   └── conversation_collector.py
├── clients/
│   └── ide-conversation-bridge/
├── scripts/
│   └── topics-provision.ts
├── storage-registry.json
├── .tgs-state/topics.json
├── archive/
├── docker-compose.yml
├── Dockerfile
├── .dockerignore
├── .env.example
├── tsconfig.json
└── package.json
```

Build output、`node_modules`、runtime log/cache、Secret実値はNavigation treeへ含めない。

## 2. Current依存方向

### Legacy/current lane

```text
api/server
  -> ingest/pipeline
     -> sanitizer
     -> receipts -> ingest/hash
     -> classifier
     -> router -> storage/registry
     -> batcher -> telegram/ratelimiter -> telegram/client
     -> indexer -> Meilisearch

api/server
  -> storage/user-storage
     -> telegram/bot-file-transport
        -> storage/chunk-manifest
        -> telegram/ratelimiter
        -> telegram/client
     -> Redis
```

Legacy/current laneはvNext Branchの実装中も本番互換のため残す。`src/api/server.ts`、現行`/ingest`、current Bot/Group、current Docker runtimeはvNext Coreへまだ切り替えていない。

### vNext Correctness / Reconciliation

```text
ingest/vnext-pipeline
  -> control/operation-ledger
  -> ingest/hash
  -> route resolver contract
  -> event committer contract
  -> derived index writer contract

control/postgres-operation-ledger
  -> control/operation-ledger
  -> generic SqlExecutor boundary
  -> migrations/0001_vnext_operation_ledger.sql

providers/telegram/hosted-event-committer
  -> provider receipt store
  -> provider error contract

providers/postgres-provider-receipt-store
  -> generic SqlExecutor boundary
  -> migrations/0002_vnext_provider_receipts.sql

reconcile/operation-reconciler
  -> control/operation-ledger
  -> provider evidence resolver contract

reconcile/receipt-evidence-resolver
  -> provider receipt store

reconcile/reconciliation-worker
  -> operation-reconciler
```

### vNext Durable Routing / Topic Provisioning

```text
registry/postgres-routing-registry
  -> generic SqlExecutor boundary
  -> migrations/0003_vnext_routing_registry.sql

registry/topic-provisioner
  -> TopicRoutingRegistry
  -> TopicProvisioningJournal
  -> ForumTopicCreator contract

registry/postgres-topic-provisioning-journal
  -> routing registry tables
  -> migrations/0004_vnext_topic_provision_attempts.sql
```

Topic Provisioningは外部Telegram副作用を前提に、作成前IntentをDurable Journalへ保存する。`REQUESTED`の結果不明をblind retryせず、明示的`NOT_COMMITTED`だけ再作成可能とする。Thread ID保存後のDB failureはactivation-only retryへ進む。

### vNext Group Placement / Provider-Bot Pool

```text
routing/group-placement
  -> ActiveGroup candidate facts
  -> caller-injected measured-pressure scorer

providers/provider-registry
  -> Provider/Bot domain contract + capability schema

providers/postgres-provider-registry
  -> generic SqlExecutor boundary
  -> migrations/0005_vnext_provider_bot_registry.sql
```

Group Placementは固定weight/thresholdを持たない。Provider/Bot health、write allowed、cooldown、measurement presenceをhard exclusionし、残ったcandidateのscoreはBenchmark/Policy側から注入する。

Provider/Bot Registryはraw Telegram Bot Tokenを保持しない。Durable Storeには`credential_ref`のみ保存する。現行`groups.provider_id` / `groups.bot_slot_id`は互換字段として残し、新Provider/Bot Poolはまだruntime dispatchへ接続しない。

### vNext Runtime Gate Foundation

```text
runtime/vnext-runtime
  -> VNext ingest contract
  -> reconciliation worker contract
  -> injected readiness contract
```

`GatedVNextRuntime`はdefault OFF。disabled時はcomponent factoryを呼ばないため、PostgreSQL / Telegram / Meili / Credential / timerへ副作用を起こさない。現時点で有効化できるprofileは`isolated`のみ。Legacy HTTP routeへの接続とproduction DB driverは未実装。

下位Moduleから`api/server`やLegacy `pipeline`への逆依存を増やさない。vNext Domainはruntime config/SecretをImportせずUnit Test可能に保つ。

## 3. Current責務

| Module | Current責務 | External dependency/state |
|---|---|---|
| `ingest/sanitizer` | Event形式検証・sanitization | none |
| `ingest/hash` | legacy互換log hashのPure Part | crypto only |
| `ingest/receipts` | legacy dedup / receipt state | filesystem / perf / config |
| `ingest/classifier` | deterministic severity classification | none |
| `ingest/router` | current static Project→Group→Topic解決 | registry/state |
| `ingest/batcher` | current text batching / flush | rate limiter |
| `ingest/indexer` | current `logs` Meili index/search | Meilisearch |
| `ingest/pipeline` | current ingest orchestration | ingest modules |
| `control/operation-ledger` | vNext operation state / idempotency / locator / recovery query contract | pure domain; in-memory impl is test/reference |
| `control/postgres-operation-ledger` | durable Ledger adapter / CAS transition / stale-state query | generic SQL executor / PostgreSQL target |
| `ingest/vnext-pipeline` | Telegram-first correctness / no-blind-retry / index-only recovery | Ledger + route/commit/index contracts |
| `providers/postgres-provider-receipt-store` | durable Provider receipt evidence | generic SQL executor / PostgreSQL target |
| `providers/telegram/hosted-event-committer` | Hosted commit receipt boundary | injected Telegram sender + receipt store |
| `reconcile/operation-reconciler` | uncertain Provider outcomeのevidence-based state resolution | Ledger + evidence resolver |
| `reconcile/receipt-evidence-resolver` | Provider receiptをReconcile evidenceへ変換 | receipt store |
| `reconcile/reconciliation-worker` | bounded periodic reconcile cycle | reconciler + timer |
| `registry/postgres-routing-registry` | Route/Pool/Group/Topic Generation durable resolution, reservation, activation | PostgreSQL target |
| `registry/postgres-topic-provisioning-journal` | Topic external-side-effectのpre/post durable evidence | PostgreSQL target |
| `registry/topic-provisioner` | reserve→journal→create→receipt→activateの安全なTopic作成 | Registry + Journal + creator contract |
| `routing/group-placement` | measured candidate exclusion + deterministic selection | externally supplied measurements/scorer |
| `providers/provider-registry` | Provider/Bot capability/state domain contract | none |
| `providers/postgres-provider-registry` | Provider/Bot/Group assignment durable registry + cooldown | PostgreSQL target |
| `runtime/vnext-runtime` | default-off isolated vNext lifecycle gate | injected components only |
| `telegram/client` | current single-Bot Bot API wrapper | Telegram Bot API |
| `telegram/ratelimiter` | current single token bucket + 429 `retry_after` | Telegram response |
| `telegram/bot-file-transport` | chunk upload/download/rollback/restart-safe delete | Telegram + deletion state |
| `storage/chunk-manifest` | current 19MiB manifest v1 validation | none |
| `storage/user-storage` | current Consumer-specific one-user/one-topic storage | Redis + Telegram transport |
| `storage/registry` | current JSON registry/topic-state loader | JSON files |
| `api/server` | Legacy Express entry, ingest/search/internal storage HTTP | current runtime modules |

## 4. Current Sourceとv1.5 Designの既知差分

`DESIGN_DECISIONS.md` KB-2026-0004は`Telegram First, Meili Second`をBaselineとしている。

current `src/ingest/pipeline.ts`は実コード上、Meili `indexer.add()`をTelegram route/deliveryより先に実行し、Telegram deliveryをnon-blocking fire-and-forgetにしている。RouterError時にも`accepted`を返す。

vNext Branchでは`src/ingest/vnext-pipeline.ts`がTelegram/provider commitをLedgerへ`TELEGRAM_COMMITTED`として確定してからDerived Indexを書く順序を実装した。ただしLegacy `/ingest`はまだこのCoordinatorへ接続していないため、current Runtimeの差分は解消済み扱いにしない。

vNext ReconciliationはReceipt Store、Evidence Resolver、WorkerまでSource実装済みだが、production Provider/runtime接続は未完。

vNext Routing Registry / Topic Provisioner / Group Placement / Provider-Bot RegistryはSourceと実PostgreSQL CIまで進んだが、production connection pool、real Telegram topic E2E、actual dispatch wiringは未完。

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

### Primary vNext Design

- `VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md`
  - complete Target Architecture
  - provider/scheduler/registry/ledger/object/event/search/recovery/security
  - Native API / Control API / S3 / WebDAV
  - commercial/unlimited-storage boundary
  - public-source component reuse/license gate
  - migration/test/cutover
- `VNEXT_DESIGN_DELTA.md`
  - v1.5/currentからvNextへの意図的差分
  - reason/evidence/compatibility/rollback
  - implementation commit tracking

### Supporting vNext Documents

- `VNEXT_TELEGRAM_CAPABILITY_AUDIT_2026-10-02.md` — Telegram facts/current gap
- `VNEXT_ARCHITECTURE_BASELINE.md` — 初期DRAFT。Design historyとして保持
- `VNEXT_PUBLIC_REFERENCE_SURVEY_2026-10-02.md` — public prior-art survey
- `VNEXT_COMMERCIAL_API_BASELINE.md` — commercial generic API baseline
- `VNEXT_BOOTSTRAP_TOPOLOGY.md` — 7 Group / 2 Bot / API-first bootstrap
- `VNEXT_SALES_CONTROL_PLANE_CONTRACT.md` — external sales/control-plane boundary
- `VNEXT_DECISION_LOG_2026-10-02.md` — append-only turn decisions

## 6. vNext Source Navigation

### Implemented foundation

```text
migrations/
├── 0001_vnext_operation_ledger.sql
├── 0002_vnext_provider_receipts.sql
├── 0003_vnext_routing_registry.sql
├── 0004_vnext_topic_provision_attempts.sql
└── 0005_vnext_provider_bot_registry.sql

src/control/                    # operation ledger domain + PostgreSQL adapter
src/ingest/vnext-pipeline*      # Telegram-first coordinator
src/providers/                  # receipt + provider/bot registry foundations
src/providers/telegram/         # Hosted event commit boundary
src/reconcile/                  # evidence resolver + reconciler + worker
src/registry/                   # routing registry + topic provisioning
src/routing/                    # measured Group Placement
src/runtime/                    # default-off isolated runtime gate
```

### Target / pending major areas

```text
src/
├── api/{native,control,admin}              # pending
├── auth/                                   # pending
├── scheduler/                              # hierarchical scheduler pending
├── providers/telegram/{hosted,local}       # concrete full providers pending
├── objects/                                # pending
├── manifests/                              # pending v2
├── integrity/                              # pending
├── replicas/                               # pending
├── search/                                 # vNext search pending
├── cache/                                  # vNext object cache pending
├── protocols/{s3,webdav}                   # pending
├── observability/                          # pending
├── operator/                               # pending
└── legacy/                                 # compatibility adapter target / pending
```

未実装Directoryを空で量産しない。server-coreのReuse/Module条件を満たす単位だけ物理分離する。

## 7. External Component Boundary

vNextは外部SourceのCode再利用前にLicense/Version/Exact SHA/File/Integration mode/Security/Compatibilityを確認する。

直接候補:

- official `tdlib/telegram-bot-api` sidecar — BSL-1.0
- `yagop/node-telegram-bot-api` — MIT
- `tgdrive/teldrive` — MIT、file-level review後のみ
- `golang-design/tgstore` — MIT、file-level review後のみ
- `apache/opendal` — Apache-2.0、pattern/optional component

License不明RepoやNo-License RepoはDesign比較だけに使い、Code copy/vendor/portしない。

## 8. Runtime / Deployment Boundary

- Current main/runtimeはvNext Branch開発中に変更しない。
- vNext Production常駐TargetもDocker Composeを標準とする。
- Initial vNext Provider/Group/Botはcurrentと隔離する。
- Runtime値は実測なしにcarry-forwardしない。
- Deploy / Runtime switch / Secret change / Provider resource mutationはMaster承認境界。
- `runtime/vnext-runtime.ts`はdefault OFFのSource Gateであり、Production接続完了を意味しない。
- production PostgreSQL driver、migration runner、HTTP `/v1` route、actual provider dispatchは別Gate。

## 9. Verification

Latest verified source before this Documentation update:

`e6273fd3270a2293cb4a23fb191212511d558893`

GitHub Actions `TGS CI` run #80: SUCCESS.

```text
NPM_CI=PASS
NPM_TEST=PASS
BUILD=PASS
POSTGRESQL_SERVICE=PASS
REAL_POSTGRES_INTEGRATION=PASS
GROUP_PLACEMENT_TESTS=PASS
PROVIDER_BOT_REGISTRY_TESTS=PASS
VNEXT_RUNTIME_GATE_TESTS=PASS
```

Real PostgreSQL Integration covers routing reservation/activation/idempotency/concurrency, Topic Provision Journal recovery evidence, and Provider/Bot capability/assignment/cooldown behavior.

Not yet verified:

```text
PRODUCTION_POSTGRES_DRIVER=NOT_IMPLEMENTED
PRODUCTION_MIGRATION_EXECUTION=NOT_EXECUTED
REAL_TELEGRAM_VNEXT_E2E=NOT_EXECUTED
VNEXT_HTTP_API=NOT_IMPLEMENTED
BENCHMARK=NOT_EXECUTED
DEPLOY=NO
RUNTIME_SWITCH=NO
MAIN_MERGE=NO
```

## 10. Documentation Gate

```text
README_UPDATE_REQUIRED=YES
PROJECT_TREE_UPDATE_REQUIRED=YES
DESIGN_DELTA_REQUIRED=YES
SYSTEM_DOCUMENT_REQUIRED=YES
```

Current source navigationとTarget Designを混在させず、Current / Baseline / Delta / Target / Implemented Sliceを別Authorityとして追跡する。
