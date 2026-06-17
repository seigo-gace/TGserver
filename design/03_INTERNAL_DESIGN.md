# 03. 内部設計書

## 3.1 モジュール構成

```txt
src/
├─ cli.ts              # CLI入口
├─ server.ts           # HTTP API入口
├─ ingest.ts           # 投入処理
├─ classifier.ts       # topic/category/tag判定
├─ meta.ts             # meta生成/検証
├─ hash.ts             # sha256生成
├─ sanitizer.ts        # secret mask
├─ formatter.ts        # Telegram本文整形
├─ telegram.ts         # Telegram送信adapter
├─ queue.ts            # BullMQ queue
├─ indexer.ts          # Meilisearch index
├─ cache.ts            # TTL cache管理
├─ cleaner.ts          # 期限切れ削除
├─ exporter.ts         # export/復元
├─ adapters/
│  ├─ tgfs.ts          # future
│  ├─ teldrive.ts      # future
│  ├─ local-bot-api.ts # future
│  └─ stream.ts        # future
└─ config/
   ├─ topic-map.ts
   └─ ttl-policy.ts
```

## 3.2 ingest処理フロー

```txt
1. input受信
2. kind判定
3. body正規化
4. secret scan
5. mask処理
6. sha256生成
7. meta生成
8. topic決定
9. Telegram本文生成
10. queue投入
11. Telegram送信
12. Meilisearch index
13. TTL cache登録
14. receipt返却
```

## 3.3 分類ロジック

優先順位:

1. 明示指定topic
2. kind + category
3. keyword rule
4. AI classifier
5. fallback topic

fallback:

```txt
KB -> KB_DECISION または KB_REQUIREMENT
LOG -> LOG_APP
FILE -> FILE
MEDIA -> MEDIA
AUDIT -> AUDIT
SYSTEM -> SYSTEM
```

## 3.4 secret mask

検知対象:

- Telegram Bot Token
- API Key
- Bearer Token
- Private Key
- SSH秘密鍵
- .env行
- email/password直書き
- URLに含まれるtoken

処理:

```txt
原文 -> scan -> mask -> hashはmask後本文で生成
```

重要:

- secretを含む原文はVPSに残さない。
- secret検知時は`privacy.contains_secret=true`にする。
- mask済みでもAUDITに検知記録を残す。

## 3.5 Telegram送信設計

### 通常KB

- 4096文字以内なら本文送信。
- 長文は分割送信。
- さらに長い場合は`.md`添付＋summary本文送信。

### LOG

- 低重要度LOGはバッチ化。
- ERROR/SECURITYは即時queue優先。
- 同一hash重複はdedupeする。

### FILE/MEDIA

- Phase 0〜2では添付とmetaのみ。
- Phase 3以降、local Bot API/tgfs/Teldrive adapterで拡張。

## 3.6 Queue設計

queue名:

```txt
tgs.telegram.high
tgs.telegram.normal
tgs.telegram.batch
tgs.index
tgs.cleanup
tgs.reindex
```

retry:

```txt
high: 5回, exponential backoff
normal: 3回
batch: 3回
index: 5回
cleanup: 2回
```

## 3.7 Index設計

Meilisearch index:

```txt
tgs_kb
tgs_log
tgs_file
tgs_media
tgs_audit
```

document:

```json
{
  "id": "tgs_20260609_xxxxxxxx",
  "hash": "sha256:...",
  "kind": "KB",
  "topic": "KB_ARCHITECTURE",
  "system": "TGS",
  "title": "TGS未来設計",
  "category": "architecture",
  "tags": ["TGS", "architecture", "decision"],
  "summary": "...",
  "normalized_text": "...",
  "telegram": {
    "chat_id": "...",
    "message_id": 123,
    "thread_id": 456
  },
  "created_at": "2026-06-09T00:00:00+09:00",
  "expires_at": "2026-06-12T00:00:00+09:00"
}
```

## 3.8 Cache削除設計

cleanerは次を削除する。

- expires_atを超えたindex document
- 一時download file
- queue完了履歴
- temporary normalized body

削除しないもの:

- Telegram上の本体
- AUDIT上の重要証跡
- topic-map/ttl-policy

## 3.9 復旧設計

障害別対応:

| 障害 | 復旧 |
|---|---|
| Meilisearch消失 | Telegramからreindex |
| Redis消失 | 未送信queueは失われるため重要投入はreceipt確認必須 |
| VPS消失 | GitHub設定 + Telegram本体から再構築 |
| Topic map破損 | backup topic-mapから復旧 |
| Telegram送信失敗 | queue retry |

## 3.10 セキュリティ設計

- .env平文をGitHubへ置かない。
- Telegram tokenは環境変数のみ。
- VPSの一時cacheはTTL削除。
- secret scanを送信前に必ず通す。
- 管理APIはlocalhostまたはCloudflare Access配下。
- audit logは別Topicに記録。
