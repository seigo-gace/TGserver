# TGS — CURSOR CODEX AGENT INSTRUCTIONS

## 🎯 MISSION
TGS (Telegram Group Server) の Phase 2a (MVP) を実装する。
ingest → Telegram保存 → Meili索引 → search の一連フローを動かす。

## 🚫 ABSOLUTE RULES (LibralCore思想・違反は禁止)
1. docs/STRUCTURE.md の構成図に従う。逸脱した配置は禁止（第六原則）。
2. 1 Module = 1責務。責務を混ぜない（第二原則）。
3. 依存は一方向。pipelineより下位はpipelineをimportしない（第四原則）。
4. ファイル削除禁止。不要物は archive/YYYY-MM-DD/ へ移動（第七原則）。
5. 実装先行禁止。STRUCTURE.md と SPEC_v1.5.md を読んでから書く。
6. Bot Tokenをコード/コメント/ログに書かない。.env のみ（config.ts経由）。
7. 全API は 127.0.0.1 バインド。0.0.0.0 禁止。

## 📏 数値の絶対定義 (混同禁止)
- Bot API一般制約 = 30 ops/sec（Bot全体）← 設計を支配しない参考値
- TGS支配制約     = 単一グループ 20通/分（= 3秒に1通）← これが上限
- メッセージ上限   = 4096字
- グループ上限     = 10プロジェクト（"50"は使用禁止・旧案）
- dedup窓         = 24時間

## 🧱 BUILD ORDER (この順で実装。飛ばさない)
Step 1:  src/types.ts            共通型
Step 2:  src/config.ts           .env読込（required()で必須検証）
Step 3:  src/perf/perf.ts        LRU / BloomFilter / AsyncBatcher
Step 4:  src/cache/cache.ts      ioredis(enableAutoPipelining:true)
Step 5:  src/telegram/ratelimiter.ts  ★最優先土台・20通/分+429
Step 6:  src/telegram/client.ts  Bot APIラッパー(sendToTopic)
Step 7:  src/ingest/sanitizer.ts hint早期reject
Step 8:  src/ingest/receipts.ts  ★確認後マーク(markSeenはflush後)
Step 9:  src/ingest/classifier.ts severity分類(O(1))
Step 10: src/storage/registry.ts registry+state読込
Step 11: src/ingest/router.ts    resolve(静的)・未provisionはRouterError
Step 12: src/ingest/indexer.ts   Meili 1ログ1doc
Step 13: src/ingest/batcher.ts   FIFO・4096束ね・改行優先分割
Step 14: src/ingest/pipeline.ts  ★Telegram First, Meili Second統合
Step 15: src/api/server.ts       Express(/health /ingest /bulk /search)
Step 16: Dockerfile / docker-compose.yml / tsconfig.json / package.json

## 🔑 CRITICAL IMPLEMENTATION CONTRACTS (絶対守る挙動)

### ratelimiter.ts
- トークンバケット: 20トークン, 3000msで補充 (= 20通/分)
- 全Telegram呼び出しは wrap() を経由（直接bot.xを呼ぶの禁止）
- 429時: err の retry_after を読み、retry_after*1000+100ms sleepして再試行
- retry_afterは自前バックオフより常に優先。最大3回。400は即throw。

### receipts.ts (★最重要・データロス禁止)
- markSeen() は Telegram送信成功後にのみ呼ぶ。送信前マーク禁止。
- 呼び出し経路: batcher.onFlushed → pipelineがmarkSeen
- hash = SHA256(project_id|message|floor(ts/60000)).slice(0,16)
- isDuplicate: bloom.mightContain → false即return / hashIndex.has
- loadFromDisk: 直近24h分のreceipts-YYYY-MM-DD.logのみ読む
- 日次ローテ。古いログは archive/ へ。

### pipeline.ts (★順序保証)
- 順序: sanitize→dedup→classify→route→batcher.add(TG)→indexer.add(Meili)
- batcher.add は markSeenしない。onFlushed callbackでmarkSeen（確認後）。
- indexer.add 失敗は console.warn のみ（Meili失敗は許容・再構築可）。
- router未provision = {status:"rejected"} を返す（throwしない）。

### batcher.ts (Phase 2aはFIFO)
- バッファキー = `${chatId}:${topicId}`
- flush条件: 4096字到達 OR maxWaitMs経過（tick 1秒間隔）
- Telegram表示はJSONのトップレベル `text` のみ。`TGS|` prefixとJSON metadataは送らない
- Meili、backfill、backup、checkpointでは生JSONを維持する
- 分割優先順位: 改行境界(\n) → 無ければ強制切断
- flush成功後に onFlushed(entries) を呼ぶ

### router.ts (静的のみ)
- resolve(projectId, severity) のみ実装
- topic_id===0 or 未登録 → RouterError("TOPIC_NOT_PROVISIONED")
- assignGroup は Phase 2b。今は実装しない。

## 🧩 TypeScript設定
- strict: true 必須
- target ES2022 / module commonjs
- 全Module export class または export function

## 📦 依存パッケージ
express / dotenv / ioredis / meilisearch / node-telegram-bot-api
(dev) typescript / ts-node / @types/express / @types/node

## ✅ 完了条件 (Phase 2a DONE)
- [ ] npm run build がエラーゼロ
- [ ] docker compose up -d で3コンテナ起動(tgs/redis/meili)
- [ ] GET /health が 200 + version返す
- [ ] POST /ingest で Telegramトピックに保存される
- [ ] 同一ログ再送で {status:"duplicate"} になる
- [ ] POST /search で Meili全文検索が返る
- [ ] 20通/分超のバーストでratelimiterが待機（詰まらず順次送信）
- [ ] 再起動後 receipts.log からdedup状態復元

## 🚧 IMPLEMENT LATER (Phase 2b・今は作らない)
GroupScheduler(2層flush) / capacity-guard / G002分散 / assignGroup
/ dead-letter-queue / topic-provisioner(provision/audit/repair)

上記は稼働pipelineの自動化を指す。Master指示による既存の単一Project provisionerと、
`scripts/project-register.js` の明示的な管理用静的登録はZERO運用として使用する。
管理入口はserver-core `scripts/tgzero_admin.py`、正本は `docs/TGSERVER_ZERO_OPERATIONS.md`。
動的再配置・無人Group作成・新しいBot/APIは追加しない。

## 📝 作業後の義務
- docs/WORK_REPORT.md に追記（上書き禁止）:
  内容 / 変更ファイル / 結果 / 懸念事項 / 次回作業
- git commit/push は許可。本番自動デプロイは禁止（人間確認後のみ）。
