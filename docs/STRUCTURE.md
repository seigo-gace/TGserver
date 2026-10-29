# TGS — STRUCTURE（構成図・絶対）
> 第六原則: この構成図に従う。逸脱する実装は禁止。

## Project Line分離

- `README_ZERO.md` = TGserver ZERO / Current legacy Runtime / Master専用Development・Server Log Group
- TGserver vNext = 別Branch / 別Authority。ZEROへ混在させない

## ディレクトリ構造
```text
tgs/
├── README.md
├── README_ZERO.md
├── PROJECT_INDEX.md
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   └── tgserver-zero-search.md
│   ├── tgserver-zero-project-map.json
│   └── workflows/
│       ├── ci.yml
│       └── tgserver-zero-search.yml
├── docs/
│   ├── STRUCTURE.md
│   ├── DOC_INDEX.md
│   ├── DESIGN_DECISIONS.md
│   ├── DESIGN_DELTA.md
│   ├── WORK_REPORT.md
│   ├── SPEC_v1.5.md
│   ├── TGSERVER_ZERO_PROJECT_INTEGRATION.md
│   └── templates/
│       └── dev-probe.yml
├── scripts/
│   ├── topics-provision.ts
│   ├── project-register.js          # explicit static registration plans/apply/recovery
│   ├── project-register.test.js
│   ├── registration-admin.py         # resumable registration -> provision -> Compose reflection
│   ├── registration_runtime.py       # current Compose preflight/rollback/loaded-state verification
│   ├── registration_admin_test.py
│   ├── tgserver-zero-bridge.js
│   └── tgserver-zero-bridge.test.js
├── src/
│   ├── types.ts
│   ├── config.ts
│   ├── perf/perf.ts
│   ├── cache/cache.ts
│   ├── telegram/
│   │   ├── client.ts
│   │   └── ratelimiter.ts
│   ├── ingest/
│   │   ├── sanitizer.ts
│   │   ├── receipts.ts
│   │   ├── classifier.ts
│   │   ├── router.ts
│   │   ├── batcher.ts
│   │   ├── indexer.ts
│   │   ├── development-event.ts
│   │   ├── development-event.test.ts
│   │   └── pipeline.ts
│   ├── storage/
│   │   └── registry.ts
│   │   └── registration-snapshot.ts  # hashes of actual startup objects, exposed by health
│   └── api/server.ts
├── collector/
│   └── conversation_collector.py
├── clients/
│   └── ide-conversation-bridge/
├── storage-registry.json
├── .tgs-state/topics.json
├── archive/
├── docker-compose.yml
├── Dockerfile
├── .dockerignore
├── .env / .env.example
├── tsconfig.json
└── package.json
```

## 依存方向（疎結合・第四原則）

Core Runtime:

```text
api -> development-event -> pipeline -> {sanitizer, receipts, classifier, router, batcher, indexer}
development-event -> {.github/tgserver-zero-project-map.json, redis hot state}
batcher -> ratelimiter -> telegram/client
all core modules -> types.ts
```

Legacy Runtime Logは従来どおり`api -> pipeline`へ直接入り、`development-event`を通らない。Canonical Development EventだけがValidation / Mapping / event_id制御後に既存Pipelineへ変換される。

TGserver ZERO GitHub Bridge:

```text
GitHub Issue
  -> .github/workflows/tgserver-zero-search.yml
  -> scripts/tgserver-zero-bridge.js
  -> .github/tgserver-zero-project-map.json
  -> existing Cloudflare Access
  -> legacy GET /health + POST /search
  -> sanitized GitHub Artifact
```

GitHub BridgeはCore Runtimeへ新しいSearch APIやSecret配布経路を追加しない。

## 責務境界（第二原則: 1 Module=1責務）
| Module | 責務 | 触ってよい外部 |
|---|---|---|
| sanitizer | ingest形式検証 | なし |
| receipts | legacy hash dedup / raw保存確認後mark | fs, perf |
| classifier | severity分類 | なし |
| router | 宛先解決 | registry, state |
| batcher | 束ね+flush | ratelimiter |
| ratelimiter | 流量制御+429 | telegram/client |
| indexer | Meili索引 | meilisearch |
| `development-event` | Canonical Development Event v1検証 / Repository+stream中央Mapping / event_id idempotency / legacy input変換 | project map, Redis hot state, pipeline |
| pipeline | ingest統合・順序。legacyはnon-blocking、Canonical laneから要求された時だけraw delivery完了を待つ | 上記Core Module |
| `tgserver-zero-bridge.js` | GitHub Issue request検証 / Project map解決 / search result sanitization | local JSON files only |
| `tgserver-zero-search.yml` | Owner-only GitHub trigger / Cloudflare Access経由read-only検索 / Artifact化 | GitHub Actions, existing TGserver ZERO API |

## Canonical Development Event internal ingress境界

- Endpointは`POST /internal/development/events`。TGserver本体のlocalhost bindを変更せず、新しい公開Log APIとして扱わない。
- Producerから`project_id`を受けず、`.github/tgserver-zero-project-map.json`を中央Mapping正本として使用する。
- Mapping解決後、`storage-registry.json`との不一致をfail-closedで拒否する。
- `event_id`はCanonical 6行SHA-256 Profileを検証し、Redis hot stateで第一Idempotency Keyとして扱う。
- `event_id=done`はTelegram raw delivery成功後だけ確定する。配送失敗時はclaimを解放してRetry可能にする。
- legacy `POST /ingest` / `POST /ingest/bulk`のnon-blocking delivery semanticsは変更しない。
- Webhook Gateway Product Coreは本Moduleの責務外。Producerは既存Generic Internal Event APIだけを利用する。
- `collector/devlog_producer.py`はCanonical validation/redaction、durable SQLite outbox、固定`tgserver-development-events` mapping、202 receipt確認だけを所有する。
- Producerは任意destination / 任意URL path / TGserver direct fallbackを受けない。
- Production routing / Secret injection / DeployはSourceとは別Runtime Gate。

## TGserver ZERO Bridge禁止境界

- Issue bodyから任意Shell Commandを実行しない。
- Project IDをIssueから直接指定させない。
- Cloudflare Secretを各Projectへ配布しない。
- vNext API / Runtime / Group / Botを参照しない。
- Deploy / restart / recreate / Server mutationを実行しない。

### 2026-10-05 opt-in server log adapter

- `collector/server_log_forwarder.py`: read-only Docker log requests, redacted durable queue, flush-receipt confirmation.
- `collector/server-log-projects.json`: explicit existing Project/container mapping.
- `collector/devlog_producer.py`: shared redaction policy reused by this adapter.
- `scripts/server-log-backfill.py`: finite operational catch-up.
- `docker-compose.server-logs.yml`: explicit activation of the existing collector.
- `docs/SERVER_LOG_FORWARDING.md`: system/activation/retry/privacy contract.

- `collector/test_server_log_forwarder.py`: native severity, stream identity, explicit mapping, privacy and durable receipt boundary regressions; executed by TGS CI.

### ZERO new-project operations

- `scripts/project-onboarding-audit.js` / `.test.js`: read-only Repo/stream, Group capacity, routing-ledger and explicit system-source audit. No Provider call or activation.
- `scripts/topics-provision-safety.test.js`: existing provisioner concurrency and provider/persistence interruption regressions.

- `collector/server_log_forwarder.py`: existing outbox owns bounded recent/history
  admission, durable Project rotation, and private metadata status; no additional
  scheduler service or Topic/Group allocation module is introduced.

### Unified ZERO operational log engine

`collector/server_log_forwarder.py` owns the fixed Docker reader, append-only
ReceiptJournal, exclusive SQLite owner and separate capture/confirm/submit/status
methods. `scripts/server-log-backfill.py` is a finite CLI adapter to that engine,
not another sender. No additional persistent service or second queue is added.
