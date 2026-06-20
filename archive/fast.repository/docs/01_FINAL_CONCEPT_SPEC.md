# 01. TGS未来完成構想 仕様概要書

## 1.1 目的

TGSは、Telegram Groupを利用した「永続保管・分類・検索・AI参照」基盤である。

主目的は以下。

1. KBを目的別に整理して長期保管する。
2. LOGを最小Topicで受け、AI生成meta/hashで細分類する。
3. VPSには永続本体を置かず、検索index・短期cache・配送制御だけを置く。
4. 将来、ファイルサーバー、ストレージサーバー、ストリーミングサーバーへ拡張できる土台にする。
5. AIが迷わず投入・分類・復元・検索できるルールを固定する。

## 1.2 最終構成

```txt
Client / App / Bot / AI / CLI
        ↓
TGS Ingest API / CLI
        ↓
Classifier
- topic決定
- category決定
- tag生成
- hash生成
- meta生成
- secret mask
        ↓
Queue / Rate Limit / Retry
        ↓
Telegram Group Topics
        ↓
Indexer
        ↓
Meilisearch TTL Index
        ↓
Search API / AI Retrieval / Export
```

## 1.3 Telegram側Topic構成

### LOG系Topic

```txt
LOG_SYSTEM
LOG_SECURITY
LOG_MEMBER
LOG_ERROR
LOG_APP
```

### KB系Topic

```txt
KB_ARCHITECTURE
KB_RULE
KB_PROMPT
KB_SERVER
KB_SECURITY
KB_API
KB_OSS
KB_DECISION
KB_TROUBLESHOOT
KB_ROADMAP
KB_REQUIREMENT
KB_MANUAL
```

### その他Topic

```txt
FILE
MEDIA
AUDIT
SYSTEM
```

## 1.4 Topic運用ルール

### LOG

- Topicは少なくする。
- 細分類はhash/meta/tagで行う。
- 長文ログは本文に全文を貼らず、要約＋hash＋必要なら添付ファイルにする。
- ERROR/SECURITYだけ即時通知優先。

### KB

- Topicを細かく分けてよい。
- 目的別収納を優先する。
- 同じKBでも検索性を上げるためmeta/tagを必ず付ける。
- AIが再利用する前提で、決定事項・未確定事項・根拠・関連ログを分離して記録する。

### FILE/MEDIA

- 初期は添付保管とmeta記録のみ。
- Phase 3以降、tgfs/Teldrive/tdlib local Bot APIと接続する。
- ストリーミングはPhase 4以降。

### AUDIT

- 改ざん検知・証跡・重要操作の記録専用。
- 削除しない。
- hash chain導入候補。

## 1.5 meta標準

```yaml
meta_version: 1
id: tgs_<timestamp>_<hash8>
system: KAGURA | V8 | TGS | Libral | Other
kind: KB | LOG | FILE | MEDIA | AUDIT | SYSTEM
topic: KB_ARCHITECTURE | LOG_ERROR | etc
title: string
category: string
sub_category: string
result: success | failed | pending | info | decision | rejected
severity: low | middle | high | critical
tags:
  - tag1
  - tag2
hash: sha256
source:
  type: ai | cli | api | app | bot | manual
  name: string
related:
  previous_hash: string | null
  evidence_ids: []
cache:
  ttl_hours: 24
  expires_at: ISO8601
privacy:
  masked: true
  contains_secret: false
created_at: ISO8601
```

## 1.6 ハッシュタグ標準

基本形:

```txt
#system #title #category #result_xxx #severity_xxx #YYYYMMDD
```

例:

```txt
#KAGURA #Runtime起動 #system #result_success #severity_low #20260609
```

KB例:

```txt
#TGS #未来設計 #architecture #decision #KB #20260609
```

エラー例:

```txt
#KAGURA #runtime #error #result_failed #severity_high #20260609
```

## 1.7 検索方針

Telegram検索は補助。
本命はVPS側の時限式index。

検索対象:

- title
- body summary
- normalized_body
- tags
- meta.system
- meta.kind
- meta.topic
- meta.category
- hash
- created_at

日本語対応:

- 正規化: 全角/半角、ひらがな/カタカナ、英数字大小、記号ゆれ
- 類義語辞書: 起動=startup、停止=shutdown、入室=join、退室=leave
- 読み替えtag: 日本語tag + 英語tagを併記

## 1.8 時限cache方針

```txt
LOG検索index: 24h
KB検索index: 72h〜30日、重要KBは再index対象
FILE一時download: 6h
MEDIA stream cache: 1h〜6h
AUDIT index: 7日〜30日
Queue job履歴: 24h
```

## 1.9 完成時の姿

- AIが投入内容を読み、Topic・hash・meta・tagを自動生成する。
- Telegramには整理済み本文が保存される。
- VPSには短期検索indexだけが残る。
- 期限後、VPS側cacheは消える。
- 後日AIが必要なKBやLOGをhash/metaで引き直せる。
- FILE/MEDIAは将来的にWebDAV/Drive/stream adapterで扱える。
