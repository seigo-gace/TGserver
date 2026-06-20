# 02. 外部設計書

## 2.1 利用者種別

| 利用者 | 操作 | 備考 |
|---|---|---|
| 管理者 | 設定、Topic map更新、監査、復旧 | 兄弟または運用者 |
| AI | KB/LOG投入、分類、検索、要約、復元 | 主要利用者 |
| アプリ/Bot | 起動ログ、エラー、イベントログ送信 | API経由 |
| CLI利用者 | 手動投入、export、reindex | UIなし初期運用 |

## 2.2 外部インターフェース

### CLI

```bash
tgs ingest --kind KB --title "TGS未来設計" --file ./docs/spec.md
tgs ingest --kind LOG --system KAGURA --category startup --body "runtime started"
tgs search "起動 エラー KAGURA" --kind LOG
tgs export --hash <sha256>
tgs reindex --topic KB_ARCHITECTURE
tgs clean --expired
```

### HTTP API

```http
POST /v1/ingest
GET  /v1/search?q=...
GET  /v1/items/:hash
POST /v1/reindex
POST /v1/export
POST /v1/admin/topic-map/reload
GET  /v1/health
```

### Telegram出力形式

```txt
#TGS #未来設計 #architecture #decision #KB #20260609

META:
meta_version: 1
id: tgs_20260609_xxxxxxxx
system: TGS
kind: KB
topic: KB_ARCHITECTURE
title: TGS未来設計
category: architecture
result: decision
severity: low
hash: sha256:...
cache_ttl_hours: 72
source_type: ai
created_at: 2026-06-09T00:00:00+09:00

SUMMARY:
TGSはTelegramを永続保管層、VPSを時限cache/search層として使う。

BODY:
本文...
```

## 2.3 画面設計

初期は画面なし。

将来候補:

- Search Console
- KB Browser
- File Manager
- Media Stream Browser
- Audit Viewer

ただしPhase 0〜2では実装しない。

## 2.4 外部設定ファイル

### topic-map.json

```json
{
  "LOG": {
    "system": "LOG_SYSTEM",
    "security": "LOG_SECURITY",
    "member": "LOG_MEMBER",
    "error": "LOG_ERROR",
    "app": "LOG_APP"
  },
  "KB": {
    "architecture": "KB_ARCHITECTURE",
    "rule": "KB_RULE",
    "prompt": "KB_PROMPT",
    "server": "KB_SERVER",
    "security": "KB_SECURITY",
    "api": "KB_API",
    "oss": "KB_OSS",
    "decision": "KB_DECISION",
    "troubleshoot": "KB_TROUBLESHOOT",
    "roadmap": "KB_ROADMAP",
    "requirement": "KB_REQUIREMENT",
    "manual": "KB_MANUAL"
  }
}
```

### ttl-policy.json

```json
{
  "LOG": 24,
  "KB": 72,
  "FILE": 6,
  "MEDIA": 3,
  "AUDIT": 168,
  "SYSTEM": 24
}
```

## 2.5 エラー応答

| code | 意味 | 対応 |
|---|---|---|
| INVALID_META | meta不足 | 必須項目を補完して再投入 |
| TOPIC_NOT_FOUND | Topic map不一致 | topic-mapを修正 |
| TELEGRAM_RATE_LIMIT | Telegram送信制限 | queueで待機・再送 |
| INDEX_FAILED | 検索index失敗 | Telegram保存成功なら後でreindex |
| SECRET_DETECTED | secret検知 | mask後に再投入 |
| CACHE_EXPIRED | cache期限切れ | Telegramから復元 |

## 2.6 外部設計上の制約

- Telegram側制限を超えない。
- VPS永続保存を前提にしない。
- UIを先に作らない。
- AI分類は必ず人間が読めるmetaに落とす。
- 失敗してもTelegram保存済みhashから復旧できる設計にする。
