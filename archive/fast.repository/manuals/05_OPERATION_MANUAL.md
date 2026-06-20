# 05. 運用Manual

## 5.1 基本運用ルール

- KBは目的別Topicに入れる。
- LOGは最小Topicに入れる。
- 細分類はAI生成meta/hash/tagで行う。
- VPSには本体を長期保存しない。
- cache/indexはTTLで消す。
- secretは送信前にmaskする。
- 重要判断はKB_DECISIONへ残す。
- ボツ案は削除せず、KB_DECISIONまたはKB_REQUIREMENTに`result: rejected`で残す。

## 5.2 KB投入手順

1. 投入対象を確認する。
2. kindをKBにする。
3. titleを人間が読める名前にする。
4. categoryを選ぶ。
5. AIにsummary/meta/tagを生成させる。
6. secret scanを通す。
7. Telegramへ保存する。
8. receipt/hashを保存する。
9. index登録する。

例:

```bash
tgs ingest --kind KB --system TGS --category architecture --title "TGS未来完成構想" --file ./docs/01_FINAL_CONCEPT_SPEC.md
```

## 5.3 LOG投入手順

### 起動ログ

```bash
tgs ingest --kind LOG --system KAGURA --category system --title "Runtime Started" --body "KAGURA runtime started"
```

Topic:

```txt
LOG_SYSTEM
```

### エラーログ

```bash
tgs ingest --kind LOG --system KAGURA --category error --severity high --title "Runtime Error" --file ./runtime-error.log
```

Topic:

```txt
LOG_ERROR
```

### 入退室ログ

```bash
tgs ingest --kind LOG --system EventBot --category member --title "User Joined" --body "@user joined event group"
```

Topic:

```txt
LOG_MEMBER
```

## 5.4 検索手順

```bash
tgs search "KAGURA 起動 エラー"
tgs search "TGS 未来設計" --kind KB
tgs search "入室 退室" --kind LOG --topic LOG_MEMBER
```

検索で見つからない場合:

1. hashで探す。
2. categoryで探す。
3. Telegram Topicを直接確認する。
4. reindexする。

```bash
tgs reindex --topic KB_ARCHITECTURE
```

## 5.5 cache削除

通常は自動。
手動実行:

```bash
tgs clean --expired
```

確認:

```bash
tgs status cache
```

## 5.6 障害時対応

### Telegram送信失敗

- queue状態を確認。
- rate limitなら待つ。
- token不正なら.envを確認。
- 同じhashで二重送信しない。

### 検索できない

- Meilisearch起動確認。
- index件数確認。
- TTLで消えていないか確認。
- Telegramからreindex。

### secret検知

- 投稿を止める。
- mask済み本文で再投入。
- AUDITに検知記録を残す。

## 5.7 Topic追加ルール

Topicを追加してよい条件:

- KBで目的別収納の価値が明確。
- 既存Topicに入れると再利用性が落ちる。
- 月10件以上の投入見込みがある。
- AI分類ルールを追加できる。

Topicを追加しない条件:

- LOGの細分類目的だけ。
- 一時的な案件。
- hash/tagで足りる。
- 人間が覚えきれない。

## 5.8 定期点検

毎週:

- ERROR件数
- SECURITY件数
- failed queue
- index容量
- TTL cleaner動作

毎月:

- KB Topic見直し
- tag辞書見直し
- ボツ案/決定事項の整理
- OSS adapter候補の再評価

