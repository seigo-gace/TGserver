# TGS — STRUCTURE（構成図・絶対）
> 第六原則: この構成図に従う。逸脱する実装は禁止。

## ディレクトリ構造
tgs/
├── PROJECT_INDEX.md
├── docs/
│   ├── STRUCTURE.md          # 本ファイル
│   ├── DOC_INDEX.md
│   ├── DESIGN_DECISIONS.md
│   ├── WORK_REPORT.md        # 追記専用
│   └── SPEC_v1.5.md
├── src/
│   ├── types.ts              # 共通型定義
│   ├── config.ts             # .env読込・設定
│   ├── perf/perf.ts          # LRU/BloomFilter/AsyncBatcher
│   ├── cache/cache.ts        # Redis client
│   ├── telegram/
│   │   ├── client.ts         # Bot APIラッパー
│   │   └── ratelimiter.ts    # 20通/分 + 429
│   ├── ingest/
│   │   ├── sanitizer.ts
│   │   ├── receipts.ts       # 確認後マーク
│   │   ├── classifier.ts
│   │   ├── router.ts         # 静的割り当て
│   │   ├── batcher.ts        # FIFO(2a)
│   │   ├── indexer.ts        # Meili
│   │   └── pipeline.ts       # Telegram First
│   ├── storage/
│   │   └── registry.ts       # storage-registry.json読込
│   └── api/server.ts         # Express
├── collector/
│   └── conversation_collector.py # IDE会話全文の自動収集
├── clients/
│   └── ide-conversation-bridge/ # VS Code / Cursor共通UI Extension
├── storage-registry.json
├── .tgs-state/topics.json
├── archive/                  # 第七原則: 退避先
├── docker-compose.yml
├── Dockerfile
├── .dockerignore            # 秘密値・実行時データをbuild contextから除外
├── .env / .env.example
├── tsconfig.json
└── package.json

## 依存方向（疎結合・第四原則）
api → pipeline → {sanitizer, receipts, classifier, router, batcher, indexer}
batcher → ratelimiter → telegram/client
全Module → types.ts（型のみ依存）
※ 逆流禁止。pipelineより下位はpipelineを知らない。

## 責務境界（第二原則: 1 Module=1責務）
| Module | 責務 | 触ってよい外部 |
|---|---|---|
| sanitizer | 形式検証 | なし |
| receipts | dedup | fs, perf |
| classifier | severity分類 | なし |
| router | 宛先解決 | registry, state |
| batcher | 束ね+flush | ratelimiter |
| ratelimiter | 流量制御+429 | telegram/client |
| indexer | Meili索引 | meilisearch |
| pipeline | 統合・順序 | 上記全部 |
