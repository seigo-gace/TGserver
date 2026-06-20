# 04. 最小仕様から未来完成までのロードマップ

## Phase 0: 設計固定・Topic準備

目的:
- TGSの棚を作る。
- AIが迷わない分類ルールを先に固定する。

実装:
- Telegram Group作成
- Topic作成
- topic-map.json作成
- ttl-policy.json作成
- meta schema固定
- secret mask rule固定

完了条件:
- Topic一覧が確定している。
- LOGとKBの分類ルールが混ざっていない。
- AI投入テンプレートがある。

## Phase 1: KBメイン投入基盤

目的:
- UIなしでKBを確実に吐き出し、Telegramへ保存できる。

実装:
- CLI ingest
- hash生成
- meta生成
- Telegram送信
- KB Topic自動振り分け
- README/Manual整備

完了条件:
- `tgs ingest --kind KB` でTopicへ保存できる。
- hash付きreceiptが返る。
- 長文KBが分割または添付保存できる。

## Phase 2: 検索・時限cache

目的:
- Telegram標準検索に頼らず、日本語検索をVPS側で高速化する。

実装:
- Meilisearch連携
- Redis/BullMQ導入
- TTL cleaner
- search API/CLI
- reindex機能

完了条件:
- 日本語keywordでKB/LOGを検索できる。
- TTL経過後にcache/indexが消える。
- Telegram本体からreindexできる。

## Phase 3: LOG運用安定化

目的:
- 起動、停止、入退室、エラー、セキュリティ、アプリログを最小Topicで処理する。

実装:
- LOG_SYSTEM
- LOG_SECURITY
- LOG_MEMBER
- LOG_ERROR
- LOG_APP
- batch送信
- high priority送信
- dedupe
- severity routing

完了条件:
- ERROR/SECURITYは即時通知。
- 低重要度LOGはバッチ送信。
- 入退室ログがエラー検索を汚さない。

## Phase 4: FILE/MEDIA基盤

目的:
- Telegramをファイル保管層として使い、VPSは一時cacheと復元だけ担当する。

実装候補:
- tdlib/telegram-bot-api local server
- tgfs adapter
- Teldrive adapter
- file manifest
- chunk manifest
- hash verify

完了条件:
- ファイルのmeta保存ができる。
- 大容量ファイルは分割/復元計画がある。
- API制限対策queueがある。

## Phase 5: Streaming応用

目的:
- MEDIAをHTTP streamとして一時配信できる。

実装候補:
- TgStream/TelePlay系参考
- stream cache
- signed URL
- range request

完了条件:
- Telegram上のmediaを一時URLで再生できる。
- cacheは期限で削除される。

## Phase 6: AI Retrieval / 自動運用

目的:
- AIがTGSから必要情報を探し、開発・運用判断に使える。

実装:
- AI search API
- citation/receipt返却
- decision log生成
- rejected idea log生成
- requirements traceability更新

完了条件:
- AIがhash/meta付きで根拠を返せる。
- 決定事項とボツ案が残る。
- 開発AIが迷わず次作業に入れる。

## Phase 7: Future Complete

目的:
- TGSがKB/LOG/FILE/MEDIA/AUDITの統合保管基盤になる。

完成状態:
- Telegram = 永続保管
- VPS = 時限cache/search/dispatch
- AI = 自動分類/検索/再構成
- FILE = WebDAV/Drive adapter
- MEDIA = Streaming adapter
- AUDIT = hash chain

