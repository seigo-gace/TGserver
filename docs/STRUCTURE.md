# TGS — STRUCTURE（Current構成・Navigation Authority）

> Current source treeと主要責務を示す。Design履歴は`SPEC_v1.5.md` / `DESIGN_DECISIONS.md`、vNext Targetは`VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md`、差分は`VNEXT_DESIGN_DELTA.md`を正とする。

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
│   └── 0001_vnext_operation_ledger.sql
├── src/
│   ├── types.ts
│   ├── config.ts
│   ├── control/
│   │   ├── operation-ledger.ts
│   │   ├── operation-ledger.test.ts
│   │   ├── postgres-operation-ledger.ts
│   │   └── postgres-operation-ledger.test.ts
│   ├── reconcile/
│   │   ├── operation-reconciler.ts
│   │   └── operation-reconciler.test.ts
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

Legacy/current lane:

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

vNext correctness/reconciliation foundation, not yet wired to HTTP/runtime:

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
  -> PostgreSQL schema: migrations/0001_vnext_operation_ledger.sql

reconcile/operation-reconciler
  -> control/operation-ledger
  -> provider evidence resolver contract
```

下位Moduleから`api/server`やLegacy `pipeline`への逆依存を増やさない。vNext Domainはruntime config/SecretをImportせずUnit Test可能に保つ。

## 3. Current責務

| Module | Current責務 | External dependency/state |
|---|---|---|
| `ingest/sanitizer` | Event形式検証・sanitization | none |
| `ingest/hash` | legacy互換log hashのPure Part | crypto only |
| `ingest/receipts` | legacy dedup / receipt state | filesystem / perf / config |
| `ingest/classifier` | deterministic severity classification | none |
| `ingest/router` | current static Project→Group→Topic解決 | registry/state |
| `ingest/batcher` | text batching / flush | rate limiter |
| `ingest/indexer` | `logs` Meili index/search | Meilisearch |
| `ingest/pipeline` | current ingest orchestration | ingest modules |
| `control/operation-ledger` | vNext Operation state machine / idempotency / locator invariant / recovery query contract | none for domain; in-memory impl is test/reference only |
| `control/postgres-operation-ledger` | vNext durable Ledger adapter / CAS transition / row mapping / stale-state query | generic SQL executor, PostgreSQL target |
| `ingest/vnext-pipeline` | vNext Telegram-first correctness orchestration / no-blind-retry / index recovery | Ledger + route/commit/index contracts |
| `reconcile/operation-reconciler` | uncertain Provider outcomeのevidence-based reconciliation | Ledger + ProviderEvidenceResolver contract |
| `telegram/client` | current single-Bot Bot API wrapper | Telegram Bot API |
| `telegram/ratelimiter` | current single token bucket + 429 `retry_after` | Telegram response |
| `telegram/bot-file-transport` | chunk upload/download/rollback/restart-safe delete | Telegram + deletion state |
| `storage/chunk-manifest` | current 19MiB manifest v1 validation | none |
| `storage/user-storage` | current Consumer-specific one-user/one-topic storage orchestration | Redis + Telegram transport |
| `storage/registry` | current JSON registry/topic-state loader | JSON files |
| `api/server` | Express entry, ingest/search/internal storage HTTP | all current runtime modules |

## 4. Current Sourceとv1.5 Designの既知差分

`DESIGN_DECISIONS.md` KB-2026-0004は`Telegram First, Meili Second`をBaselineとしている。

しかしcurrent `src/ingest/pipeline.ts`は実コード上、Meili `indexer.add()`をTelegram route/deliveryより先に実行し、Telegram deliveryをnon-blocking fire-and-forgetにしている。RouterError時にも`accepted`を返す。

vNext Branchでは`src/ingest/vnext-pipeline.ts`がTelegram/provider commitをLedgerへ`TELEGRAM_COMMITTED`として確定してからDerived Indexを書く順序を実装した。ただしLegacy `/ingest` routeはまだこのCoordinatorへ接続していないため、current Runtimeの差分は解消済み扱いにしない。

`src/reconcile/operation-reconciler.ts`は`DELIVERING` / `AMBIGUOUS_PROVIDER_ACK`のstale operationをLedgerから取得し、Provider証拠が`COMMITTED`または`NOT_COMMITTED`の場合にだけ状態を確定する。`UNKNOWN`、Provider resolver failure、CAS raceでは推測上書きをしない。Concrete Telegram evidence resolver/runtime scheduleは未接続。

正式修正Targetと進捗は`VNEXT_DESIGN_DELTA.md` D-001/D-002/D-024を正とする。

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
  - 5-tier logical architecture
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

Correctness/Reconciliation実装Sliceとして次が実在する。

```text
src/control/
├── operation-ledger.ts
├── operation-ledger.test.ts
├── postgres-operation-ledger.ts
└── postgres-operation-ledger.test.ts

src/ingest/
├── hash.ts
├── vnext-pipeline.ts
└── vnext-pipeline.test.ts

src/reconcile/
├── operation-reconciler.ts
└── operation-reconciler.test.ts

migrations/
└── 0001_vnext_operation_ledger.sql
```

Target全体は引き続き以下で、未実装Directoryを空で量産しない。

```text
src/
├── api/{native,control,admin}              # target / pending
├── auth/                                   # target / pending
├── control/                                # foundation implemented, runtime driver pending
├── registry/                               # target / pending
├── routing/                                # target / pending
├── scheduler/                              # target / pending
├── providers/telegram/{hosted,local}       # target / pending
├── ingest/vnext-pipeline                   # foundation implemented, runtime wiring pending
├── objects/                                # target / pending
├── manifests/                              # target / pending
├── integrity/                              # target / pending
├── replicas/                               # target / pending
├── search/                                 # target / pending
├── reconcile/operation-reconciler          # core implemented, evidence adapter/runtime schedule pending
├── cache/                                  # current cache exists; vNext object cache pending
├── protocols/{s3,webdav}                   # target / pending
├── observability/                          # target / pending
├── operator/                               # target / pending
└── legacy/                                 # target / pending
```

server-coreのReuse/Module条件を満たす単位だけ物理分離する。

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
- Deploy / Runtime switch / Provider resource mutationはMaster承認境界。
- Correctness/Reconciliation foundationはRuntime未接続。PostgreSQL client wiring、migration execution、provider/evidence adapter、HTTP route接続は別Gate。

## 9. Verification

First correctness foundation implementation SHA:

`2882598210f43001c9a777416369c5bb9b6106bf`

GitHub Actions `TGS CI` run #39: SUCCESS.

Reconciliation core implementation SHA:

`6ae1afd5c802548b08b16f03e50ee300cf099dd4`

GitHub Actions `TGS CI` run #50:

```text
RESULT=SUCCESS
NPM_CI=PASS
NPM_TEST=PASS
BUILD=PASS
LEDGER_TESTS=PASS
POSTGRES_ADAPTER_TESTS=PASS
VNEXT_INGEST_TESTS=PASS
RECONCILIATION_TESTS=PASS
EXISTING_STORAGE_TESTS=PASS
```

The first CI attempt in the earlier slice exposed a runtime-config coupling because `vnext-pipeline` imported hash logic through `receipts.ts`. `computeHash` was extracted to the secret-free `ingest/hash.ts` Pure Part, then run #39 passed. This was a correctness/architecture fix, not a hidden test bypass.

## 10. Documentation Gate

```text
README_UPDATE_REQUIRED=YES
PROJECT_TREE_UPDATE_REQUIRED=YES
DESIGN_DELTA_REQUIRED=YES
SYSTEM_DOCUMENT_REQUIRED=YES
```

Current source navigationとTarget Designを混在させず、Current / Baseline / Delta / Target / Implemented Sliceを別Authorityとして追跡する。
