# 06. AI開発指示書

## 6.1 AIの役割

AIはTGSにおいて以下を行う。

- 入力内容の分類
- Topic決定
- meta生成
- hash/tag生成補助
- secret検知補助
- summary生成
- 検索query再構成
- 決定事項/ボツ案/未確定事項の分離
- 開発ロードマップ更新

## 6.2 AIが守る分類原則

1. LOGはTopicを増やさない。
2. KBは目的別Topicに細かく分けてよい。
3. FILE/MEDIAは初期はmeta保存だけ。
4. AUDITは重要操作・改ざん検知・証跡だけ。
5. 不明なものは勝手に確定せず`result: pending`にする。
6. 推測は`assumption: true`を付ける。
7. ボツ案は消さず`result: rejected`で残す。

## 6.3 AI出力テンプレート

```yaml
classification:
  kind: KB | LOG | FILE | MEDIA | AUDIT | SYSTEM
  topic: string
  system: string
  title: string
  category: string
  sub_category: string
  result: success | failed | pending | info | decision | rejected
  severity: low | middle | high | critical
  tags: []
  reason: string
  assumption: false
summary: string
body_for_telegram: string
risk:
  contains_secret: false
  privacy_note: string
roadmap_impact:
  phase: Phase 0-7
  change_required: true | false
  details: string
```

## 6.4 開発AIへの実装指示

開発AIは以下の順で作る。

1. schema.ts
2. hash.ts
3. sanitizer.ts
4. classifier.ts
5. formatter.ts
6. telegram.ts
7. queue.ts
8. indexer.ts
9. cleaner.ts
10. cli.ts
11. server.ts
12. tests
13. README

一括で巨大実装しない。
モジュールごとにテストを書く。

## 6.5 合格条件

- KB投入で正しいKB Topicに入る。
- LOG投入でLOG Topicが5種以内に収まる。
- secretがmaskされる。
- hashが生成される。
- Telegram本文にMETAが入る。
- indexに登録される。
- TTLで消える。
- Telegram本体からreindexできる。

## 6.6 AIが迷った時の判断

- 開発ルール/設計思想 → KB_RULE / KB_ARCHITECTURE
- サーバー手順 → KB_SERVER
- セキュリティ → KB_SECURITY
- API仕様 → KB_API
- OSS調査 → KB_OSS
- 決定事項 → KB_DECISION
- 未確定 → KB_REQUIREMENT + result: pending
- エラー解決 → KB_TROUBLESHOOT
- 起動/停止 → LOG_SYSTEM
- 入退室 → LOG_MEMBER
- 権限/BAN/異常 → LOG_SECURITY
- 例外/失敗 → LOG_ERROR
- 通常操作 → LOG_APP
