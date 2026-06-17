# 07. 抜け漏れ検証・懸念点・受入基準

## 7.1 要求照合表

| 要求 | 反映先 | 状態 |
|---|---|---|
| Topicは増やしすぎない | LOG最小Topic | 反映済み |
| KBは細分類OK | KB Topic細分化 | 反映済み |
| hash/metaで細分類 | meta schema/tag標準 | 反映済み |
| AIが自動生成/振り分け | AI開発指示書 | 反映済み |
| VPSは時限cache | TTL policy/internal design | 反映済み |
| 日本語検索改善 | Meilisearch/正規化 | 反映済み |
| File Manager/Streaming未来拡張 | roadmap Phase 4-5 | 反映済み |
| OSS掛け合わせ | evidence/OSS一覧 | 反映済み |
| ボツ案も残す | rejected ideas | 反映済み |
| AIと人間が読める書類 | docs/manual/design | 反映済み |

## 7.2 懸念点

### Telegram API制限

対策:
- Queue
- rate limit
- retry
- batch
- local Bot API検討

### Telegramアカウント/API利用制限

対策:
- Teldrive/tgfs系をそのまま酷使しない。
- adapter化して制御する。
- 高頻度アクセスはcache経由。

### 日本語検索精度

対策:
- Meilisearch導入。
- 日本語/英語tag併記。
- 正規化辞書を持つ。

### VPS容量

対策:
- 本体保存禁止。
- TTL削除。
- 添付一時cacheは短時間。

### secret混入

対策:
- sanitizer必須。
- secret検知時は投稿停止またはmask。
- AUDITへ記録。

### Topic map破綻

対策:
- LOG Topicは固定。
- KB Topic追加は条件付き。
- topic-map.jsonで管理。

## 7.3 受入基準

### 最小完成 90%基準

- [ ] KBがTopic分類される
- [ ] LOGが5系統に分類される
- [ ] meta/hash/tagが自動生成される
- [ ] Telegramに保存される
- [ ] Meilisearchにindexされる
- [ ] TTLでVPS cacheが消える
- [ ] secret maskが動く
- [ ] reindexできる
- [ ] README/manualがある
- [ ] AI開発指示書がある

### 未来完成基準

- [ ] tdlib local Bot API接続
- [ ] tgfs/Teldrive adapter
- [ ] File manifest/chunk manifest
- [ ] streaming adapter
- [ ] audit hash chain
- [ ] AI Retrieval API
- [ ] export/import完全復旧

## 7.4 自己レビュー結果

今回の書類で反映済み:

- 構想仕様
- 外部設計
- 内部設計
- 運用Manual
- AI開発指示
- Roadmap
- Evidence/根拠/ボツ案
- Gap Review

未実装/未来実装:

- 実コードへの完全反映
- tgfs/Teldrive adapter
- streaming
- audit hash chain
- Cloudflare Access/systemd/GPG詳細手順

判断:
- 構想・設計・運用・ロードマップとしては90%以上の着地点。
- 実装着手前に必要な書類は揃っている。
- 次工程は既存`tgs-kb-main`へこの設計を反映して、Phase 1→Phase 2を実装すること。
