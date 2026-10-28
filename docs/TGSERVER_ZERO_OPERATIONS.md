# TGserver ZERO v1.5 — 本番運用・Topic台帳保護ルール

**Owner:** `seigo-gace/TGserver`（既存のZERO v1.5本番）
**関連する共通契約:** `G-ACE-inc/server-core/docs/PROJECT_INTEGRATION_RULES.md`
**目的:** Webhook Gatewayと同様に、GitHub Source／Live Runtime／Provider実体／復旧証拠を分離し、Topicの重複作成や既存ログの配送先消失を防ぐ。vNextはこの運用に混ぜない。

## 1. 三つのAuthorityを混ぜない

| 情報 | 正本 | 意味 |
|---|---|---|
| ProjectとGroupの割当 | `storage-registry.json` の承認済み設計。Liveでは同名のbind-mountファイル | `P013=Webhook Gateway`、`P014=G-ACE開発KB`、`P015=Gserver` の所属とTopicキー |
| 既存Topicの実IDとrouting | VPS **Live** `.tgs-state/topics.json` + その取得時点のバックアップ | `topic_id` を使い既存物理Topicへ送る。GitHubに追跡されたstate snapshotは本番の証明ではない |
| Telegram実Topic | 既存GroupのProvider資産 + 認証済み実投稿や過去運用証拠 | 台帳に記載がないだけで、Provider上のTopicが消えているとは断定できない |

`config/topic-display-labels.json` は**人間向け表示名の管理表**。既存`Pxxx_severity`キー、Project ID、Group ID、`message_thread_id`は変更しない。表示名は`P013｜Webhook Gateway｜エラー`、`P014｜G-ACE 開発KB｜警告`、`P015｜Gserver｜情報`の形式を採用する。**Source表示名を変更してもTelegram上のTopic名は自動的には変わらない。** 既存Topicの表示名変更は復元した実Topic IDを使う`editForumTopic`等の別の保護されたProvider変更として扱う。Topicを削除して再作成したり、内部Topicキーを表示名へ置換しない。

## 2. 上限・ログ停止を正しく扱う

- 単一Telegram Groupの送信予算は**20通/分**。これは20 Topic上限ではない。
- 1 Group最大10 Project、1 Projectの標準severityは `error/warn/info/debug/trace` の5種。Groupの通常運用は最大50 Topic。Registryの `max_topics=1000` は別の形式上の値であり、運用上の無制限な新設許可ではない。
- Producerの開発／送信が止まっている期間の「新規ログ0件」は障害判定に使わない。受信イベントの発生有無、Gateway受領、Worker配送、Telegram raw、Meilisearch索引を区別する。

## 3. 実行前の必須照合（NO-GO条件）

1. 対象のCurrent、Source HEAD、Live Checkout HEAD、Container/image、Live Registry/stateとGroupを照合し、SourceをLiveに勝手に上書きしない。
2. Live `topics.json` と**実Hostの過去バックアップ**、GitHub側の古いSnapshot、Providerでの作成／投稿証拠を区別する。バックアップ同士で`topic_id`が不一致なら未解決として止める。復旧候補が一つに定まる場合も、書込は別の保護変更として扱う。
3. 実Topicの名称・ID・Groupと台帳の対応が不明な場合、**「MISSING」から自動新設しない**。Telegram Bot APIでTopicを全件安全列挙できる前提を置かない。
4. Registryの`max_projects`、Projectの一意割当、Group／Topicの重複、Topic ID衝突、5 severity構成、既存Projectの不変性を確認する。
5. Stateバックアップとrollback手順がない状態でTopic作成・rename・Registry反映・サービス再起動を行わない。秘密鍵・Token・ユーザー情報・未マスクのLiveログはGitHub/Notionに記録しない。
6. `scripts/topic-ledger-audit.js` は**読取専用**。引数で明示した実Liveパスを読ませ、既存バックアップは`--backup`で渡す。Source内のstate snapshotをLiveと呼ばない。

監査例（`<...>`は既存VPSで実測したパスへ置換、実行前に所有Host／ファイルを確認）：

```bash
node scripts/topic-ledger-audit.js \
  --registry <LIVE_REGISTRY_JSON> \
  --state <LIVE_TOPICS_JSON> \
  --backup <KNOWN_RUNTIME_BACKUP_JSON>
```

全体なら全Project、`--project P015`ならP015だけを**監査**する。結果の`RECOVERY_REQUIRED`は復旧候補あり、`UNVERIFIED_MISSING`は存在不明、`CONFLICT`は要調査。いずれも新Topic作成の許可ではない。監査結果はTopic IDの実値を出力しない。既存Stateを一切書き換えない。

新Topicを本当に作成する場合の保護フラグは、監査時の`state_sha256`をそのまま使う`--baseline-sha256 <64桁SHA256>`。Registry/Stateの過去バックアップとProvider側の一致確認が先に必要で、**このSHA一致だけではTopic作成の許可にならない**。実Stateが監査後に変更されたらProvisionerは拒否する。

## 4. 保護された変更の順序

- **既存Topic復元:** Liveとバックアップを完全比較し、実在するTopicのGroup・Topic ID・名称の一致が検証できたレコードだけを加算復元する。Project/Severityの個別対応、変更前後の件数、バックアップと差分を残す。既存値の上書き・欠落行の削除をしない。復旧不能な項目を推定値で埋めない。
- **新規Project:** Source Registry／人間向け名称／Reader map／Gateway連携契約を同期し、既存Groupの空きと既存Topicの重複防止を確認。Live Registryの変更時は**承認済み差分だけ**適用し、P001-P014全体を古いファイルで置換しない。
- **Topic新設:** 上記復旧・監査のあと、実際に新設が必要なProjectだけ `--project Pxxx --confirm-live-state --baseline-sha256 <監査済みSHA256>` を指定。**`--group G002`等の一括新設は禁止**。Provider作成結果の実IDを直ちにLive stateへ持続化する。途中失敗時は生成済みIDを消さず、次回差分から再開する。
- **Topicの表示名変更:** 既存 `scripts/topic-title-rename.js` はデフォルト読取専用。既存Live台帳の `--state`、独立した過去バックアップの `--backup`、`--project`、`--severity`、ラベル台帳の `--labels`、`--registry` を明示する。変更を実施する場合のみ既存Provider Topic IDの歴史一致、監査SHA `--baseline-sha256`、実測した旧名 `--current-title`、単発 `--apply --confirm-live-state` が必要。実行結果のProvider受理だけでUI反映確認を完了扱いしない。これは**保護された本番Provider変更を許可する仕組みではなく、既存Ownerの権限境界内でのみ使用する実装**。
- **Topicの表示名変更（対象の順序）:** Project IDを含む、名称だけで用途が分かる書式を先にレビューする。既存`topic_id`へのTelegram Topic renameのみ使用し、名前変更前の名称と物理IDの対応を安全な運用台帳に保全。新Topic作成・内部routingキー変更は行わない。1件canary後に対象範囲を広げ、失敗時は旧名へ戻せることを確認する。
- **Runtime反映:** `src/storage/registry.ts` は起動時にRegistry/stateを読む。ファイル反映だけでは有効にならない。対象の既存TGserverだけを承認済み経路で再起動し、image/health/Registry/Topic stateの**実機readback**を行う。古いcheckoutからの`pull/reset`や`.tgs-state`上書きは禁止。
- **通信テスト:** 既存Gateway配送先のlive受入と認証付きprivate経路を確認後、少量の非機密 canary で、Producer → Gateway durable 202 → Gateway delivery → TGserver ingest → **Telegram raw** → Meili/中央Readerを同一相関で確認。legacy `/ingest/bulk` の200 acceptedはraw到達保証ではない。

## 5. バックアップ／失敗・復旧

- 変更前にLive Registry、Live Topic state、改名前のTopic名一覧、稼働image/commitの証拠を保存し、バックアップのSHA256と読戻しを確認する。Registryとstateは一対のスナップショットとして扱う。
- 以前の完全なバックアップがある場合、その証拠を優先して欠落の原因を調べる。バックアップが古い場合、最新Topic IDを消して丸ごと置き換えない。
- Runtime不具合なら最初に送信を保留し、必要最小の差分を撤回する。**Provider上に実Topicが存在する場合、台帳復旧のためにTelegram Topic削除・再作成をしない。**
- 名前のrollbackは以前のTopic名へのrename。登録・Routerのrollbackは既存Topic IDとログ正本を保持したまま実施。事故の生ログや秘密情報を公開Issueへ転記しない。
- 失敗は`REGISTRY_DRIFT`、`STATE_HISTORY_DIVERGED`、`PROVIDER_ID_UNVERIFIED`、`TOPIC_DUPLICATE_RISK`、`INGEST_ACCEPTED_RAW_UNVERIFIED`、`INDEX_NOT_VERIFIED`のように原因・未確認領域を区別する。

## 6. 証拠と完了条件

GitHubの対象Currentに、対象Project ID、変更を行った実Host、Source/Live各SHA、対象Group、変更前後の状態件数、Topic ID対応の検証方法、実行主体、readback結果、rollback先を**秘密や生のPrivate Topic IDを漏らさない形で**記録する。Notionには要約、GitHubには技術的Continuationを残す。

**合格を分ける:** `SOURCE_REGISTERED`／`LIVE_REGISTRY_LOADED`／`TOPIC_ID_MATCH_VERIFIED`／`DISPLAY_TITLE_VERIFIED`／`GATEWAY_RECEIVED`／`TGS_ACCEPTED`／`TELEGRAM_RAW_VERIFIED`／`SEARCH_VERIFIED`。最後まで確認できた項目だけをPASSとする。

### 現在のP015未完了事項（2026-10-28）

2026-10-04の65/65 Topic、10-07のP014を含む70 route、10-13の一部台帳復旧、10-28のCurrent Live台帳にP011/P012/P014が見えないという**時系列不整合が存在**。MasterはTelegram Group UIでP014まで存在すると報告。先に10-07/10-08のRuntime証拠と10-13復旧バックアップから既存Topic IDを照合し、P001-P014の復旧を計画する。**P015作成・既存Topic rename・Live反映を現時点で実行しない。**
