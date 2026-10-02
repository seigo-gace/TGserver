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
├── src/
│   ├── types.ts
│   ├── config.ts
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
│   │   ├── receipts.ts
│   │   ├── classifier.ts
│   │   ├── router.ts
│   │   ├── batcher.ts
│   │   ├── indexer.ts
│   │   └── pipeline.ts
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

```text
api/server
  -> ingest/pipeline
     -> sanitizer
     -> receipts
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

下位Moduleから`api/server`や`pipeline`への逆依存を増やさない。

## 3. Current責務

| Module | Current責務 | External dependency/state |
|---|---|---|
| `ingest/sanitizer` | Event形式検証・sanitization | none |
| `ingest/receipts` | dedup / receipt state | filesystem / perf |
| `ingest/classifier` | deterministic severity classification | none |
| `ingest/router` | current static Project→Group→Topic解決 | registry/state |
| `ingest/batcher` | text batching / flush | rate limiter |
| `ingest/indexer` | `logs` Meili index/search | Meilisearch |
| `ingest/pipeline` | current ingest orchestration | ingest modules |
| `telegram/client` | current single-Bot Bot API wrapper | Telegram Bot API |
| `telegram/ratelimiter` | current single token bucket + 429 `retry_after` | Telegram response |
| `telegram/bot-file-transport` | chunk upload/download/rollback/restart-safe delete | Telegram + deletion state |
| `storage/chunk-manifest` | current 19MiB manifest v1 validation | none |
| `storage/user-storage` | current Consumer-specific one-user/one-topic storage orchestration | Redis + Telegram transport |
| `storage/registry` | current JSON registry/topic-state loader | JSON files |
| `api/server` | Express entry, ingest/search/internal storage HTTP | all above |

## 4. Current Sourceとv1.5 Designの既知差分

`DESIGN_DECISIONS.md` KB-2026-0004は`Telegram First, Meili Second`をBaselineとしている。

しかしcurrent `src/ingest/pipeline.ts`は実コード上、Meili `indexer.add()`をTelegram route/deliveryより先に実行し、Telegram deliveryをnon-blocking fire-and-forgetにしている。RouterError時にも`accepted`を返す。

したがって本STRUCTUREはcurrent sourceを事実として記載し、`pipeline.ts`を「Telegram First実装済み」とは表記しない。vNextでの正式修正Targetは`VNEXT_DESIGN_DELTA.md` D-001を正とする。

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

## 6. vNext Target Source Navigation

これは**Target Designであり、まだ存在するSource treeではない**。

```text
src/
├── api/{native,control,admin}
├── auth/
├── control-store/
├── ledger/
├── registry/
├── routing/
├── scheduler/
├── providers/telegram/{hosted,local}
├── events/
├── objects/
├── manifests/
├── integrity/
├── replicas/
├── search/
├── reconcile/
├── cache/
├── protocols/{s3,webdav}
├── observability/
├── operator/
└── legacy/
```

実装時に空DirectoryやInterfaceだけを先行量産しない。server-coreのReuse/Module条件を満たす単位だけ物理分離する。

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

## 9. Documentation Gate

この更新で今回のGateは以下を満たす。

```text
README_UPDATE_REQUIRED=YES
PROJECT_TREE_UPDATE_REQUIRED=YES
DESIGN_DELTA_REQUIRED=YES
SYSTEM_DOCUMENT_REQUIRED=YES
```

Current source navigationとTarget Designを混在させず、Current / Baseline / Delta / Targetを別Authorityとして追跡する。
