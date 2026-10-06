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
│       ├── tgserver-zero-search.yml
│       └── tgserver-zero-devlog-relay.yml
├── docs/
│   ├── STRUCTURE.md
│   ├── DOC_INDEX.md
│   ├── DESIGN_DECISIONS.md
│   ├── WORK_REPORT.md
│   ├── SPEC_v1.5.md
│   ├── TGSERVER_ZERO_PROJECT_INTEGRATION.md
│   └── templates/
│       └── dev-probe.yml
├── scripts/
│   ├── topics-provision.ts
│   ├── tgserver-zero-bridge.js
│   ├── tgserver-zero-bridge.test.js
│   ├── tgserver-zero-devlog-relay.js
│   └── tgserver-zero-devlog-relay.test.js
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
│   │   └── pipeline.ts
│   ├── storage/
│   │   └── registry.ts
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
api -> pipeline -> {sanitizer, receipts, classifier, router, batcher, indexer}
batcher -> ratelimiter -> telegram/client
all core modules -> types.ts
```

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

TGserver ZERO CHAT Development Log Relay:

```text
owner-only [DEVLOG] Issue Comment
  -> .github/workflows/tgserver-zero-devlog-relay.yml
  -> scripts/tgserver-zero-devlog-relay.js
  -> .github/tgserver-zero-project-map.json
  -> existing Cloudflare Access
  -> legacy POST /ingest
  -> Telegram / Meilisearch
  -> existing ZERO Central Reader
```

RelayはCore Runtimeへ新しいAPIを追加しない。Project IDは既存Mapから解決し、入力から直接受けない。会話全文・内部推論ではなくredacted済みの観測可能Checkpointだけを扱う。

## 責務境界（第二原則: 1 Module=1責務）
| Module | 責務 | 触ってよい外部 |
|---|---|---|
| sanitizer | ingest形式検証 | なし |
| receipts | dedup | fs, perf |
| classifier | severity分類 | なし |
| router | 宛先解決 | registry, state |
| batcher | 束ね+flush | ratelimiter |
| ratelimiter | 流量制御+429 | telegram/client |
| indexer | Meili索引 | meilisearch |
| pipeline | ingest統合・順序 | 上記全部 |
| `tgserver-zero-bridge.js` | GitHub Issue request検証 / Project map解決 / search result sanitization | local JSON files only |
| `tgserver-zero-search.yml` | Owner-only GitHub trigger / Cloudflare Access経由read-only検索 / Artifact化 | GitHub Actions, existing TGserver ZERO API |
| `tgserver-zero-devlog-relay.js` | [DEVLOG] allow-list検証 / Project map解決 / fixed `/ingest` request生成 | local JSON + existing ZERO API contract |
| `tgserver-zero-devlog-relay.yml` | Owner-only Issue Comment trigger / existing Cloudflare Access経由write relay / bounded receipt | GitHub Actions, existing TGserver ZERO API |

## TGserver ZERO Bridge禁止境界

- Issue bodyから任意Shell Commandを実行しない。
- [DEVLOG]入力から任意Shell Command、任意Target URL、`project_id`を受けない。
- [DEVLOG]へSecret、会話全文、内部推論、chain-of-thought、tool dumpを保存しない。
- Project IDをIssueから直接指定させない。
- Cloudflare Secretを各Projectへ配布しない。
- vNext API / Runtime / Group / Botを参照しない。
- Deploy / restart / recreate / Server mutationを実行しない。
