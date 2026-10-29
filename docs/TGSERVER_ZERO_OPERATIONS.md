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

GitHubの対象Currentに、対象Project ID、変更を行った実Host、Source/Live各SHA、対象Group、変更前後の状態件数、Topic ID対応の検証方法、実行主体、readback結果、rollback先を**秘密や生のPrivate Topic IDを漏らさない形で**記録する。Notionへの要約はGPTアプリCHATにだけ適用する。SERVER_AIの本作業記録はGitHubに残し、Notion作業を追加しない。

**合格を分ける:** `SOURCE_REGISTERED`／`LIVE_REGISTRY_LOADED`／`TOPIC_ID_MATCH_VERIFIED`／`DISPLAY_TITLE_VERIFIED`／`GATEWAY_RECEIVED`／`TGS_ACCEPTED`／`TELEGRAM_RAW_VERIFIED`／`SEARCH_VERIFIED`。最後まで確認できた項目だけをPASSとする。

### 2026-10-29 JST 照合済み状態と新規登録

10月28日の[#50復旧記録](https://github.com/seigo-gace/TGserver/issues/50)の記載だけに依存せず、Live stateを再照合した。P001–P015は75 route、欠落・物理ID衝突なし。G001は10/10、G002は5/10。P015の既存canaryは検索の同一eventIdにTelegram message相関を持つ。**P015の再作成は禁止**。これは全履歴coverageやPCからの送信完了を証明しない。最新技術証拠はCurrent #50の追記を参照する。

新規Repo/streamの初動は、既存番号・別stream・名称違いを先に調べる。Reader map未登録とTopic未作成を混同しない。

```bash
npm run topics:onboarding-audit -- --repo seigo-gace/G-ACEserver --stream default \
  --registry <LIVE_REGISTRY_JSON> --state <LIVE_TOPICS_JSON>
```

HostにNode/npmがない既存VPSでは、Live checkoutを確認してそのディレクトリから次を実行できる。Source worktreeからの実行結果をLiveと呼ばない。

```bash
docker run --rm --network none -v "$PWD:/work:ro" -w /work node:20-alpine \
  node scripts/project-onboarding-audit.js --repo seigo-gace/G-ACEserver --stream default \
  --registry /work/storage-registry.json --state /work/.tgs-state/topics.json
```

このコマンドは書込・Provider呼出しゼロ。空きProject数、既存Project ID、5 severity台帳、system収集対象を示す。`RUNTIME_NOT_VERIFIED`は実際にProducer/Runtimeを検証するまで維持する。未登録Repoだから新P番号を発行するのではなく、既存Registry/Repository authorityとの照合が先。

新規導入は以下を一つの変更単位にする。

1. 所有Repo/stream、既存番号、Group空き、表示名、記録対象と非対象を確認。G001には追加しない。10 Project/Groupと50標準Topic/GroupはZEROの運用上限。`max_topics=1000`をTelegramの保証値や新設許可として扱わない。
2. `storage-registry.json` / `config/topic-display-labels.json` / `.github/tgserver-zero-project-map.json`を加算同期。systemログは実在する本番コンテナだけ`collector/server-log-projects.json`へ明示登録。コンテナがない開発専用Projectには架空のsystem sourceを作らない。
3. Live台帳・独立バックアップ・Provider作成履歴を監査。欠落はまず復旧し、真に新しいProjectのみ既存provisionerを使う。下記の明示的な管理コマンドで空きGroupへの静的割当を計画する。稼働Routerの動的割当・既存Project移動・Telegram Group自動作成は行わない。
4. RegistryとRepo mapは起動時読込。Composeのbind mount先の実ファイルとコンテナ内readbackを比較し、対象サービスだけ反映する。ディスク上で更新しただけでは`LIVE_REGISTRY_LOADED`にしない。
5. system収集、Canonical開発イベント、Readerを別々に確認する。Gatewayの既存宛先/認証を再利用し、少量の同一eventIdで202受領→delivery→Telegram flush hash/message相関→検索まで検証。PC発のProducerはPC発の実測が必要。

Provisionerはstate隣の排他lock、原子的置換、fsyncを使用する。Provider呼出し前にprivateな`*.provision-intent.json`を保存し、成功IDを記録してstateへ反映後に消す。応答不明/保存失敗では残したintentを照合してから再開する。lockやintentを理由なしに削除して再実行しない。クラッシュ後は生存processとProvider/台帳を確認する。台帳ロールバックだけでProvider Topicを消せたとは扱わない。

### server-coreからの登録・増設管理（2026-10-29）

入口はserver-coreの `python3 scripts/tgzero_admin.py`。実装・台帳の所有者は本Repositoryの `scripts/project-register.js` であり、server-coreへコピー台帳や独自Botを作らない。NodeがHostにない場合も既存Dockerで実行する。通常はVPS Live checkoutを読む。`--tgserver-root`は所有者が特定した実パスか隔離検証先を指定するためのもの。GitHub snapshotで本番の欠落判定をしない。

1. `python3 scripts/tgzero_admin.py status` でGroup空き、台帳整合、保留中トランザクション、State SHA256を取得する。
2. 既存番号/Repo/streamを照合し、privateなmode700ディレクトリにrequest JSONを作る。新Projectは `repo`, `stream`（省略時default）, `name`, `display_name`、必要なら実在する `containers` 配列を指定する。既存Projectにstreamだけ追加する場合は `project_id` を明示する。例：`{"repo":"owner/new-repo","name":"new-repo","display_name":"新Project"}`。この例は架空の検証用であり本番登録対象ではない。
3. `python3 scripts/tgzero_admin.py plan-project --request <PRIVATE_DIR>/request.json --plan <PRIVATE_DIR>/plan.json`。同一Repo/streamは既存番号を再利用、異なる既存名称/割当との衝突は停止。空きのある最初のGroupへ**新規分のみ**静的割当。`group`明示時はそのGroupだけを使用する。
4. 出力したdigestを指定して `python3 scripts/tgzero_admin.py apply --plan <PRIVATE_DIR>/plan.json --digest <PLAN_SHA256>`。計画の再計算と全入力ファイルSHA照合後、Registry・表示名・Reader map・明示したsystem manifestを同期する。State/既存Topicは書き換えず、Provider呼出しゼロ。変更なしなら書込みゼロ。
5. `python3 scripts/tgzero_admin.py audit-topics` の後、真の新規Projectのみ `python3 scripts/tgzero_admin.py provision --project <Pxxx> --state-sha256 <LIVE_STATE_SHA256>`。既存の単一Project provisionerと稼働イメージの依存を再利用する。Bot権限・Forum・intent・バックアップ・Live Stateの確認は省略しない。完了後はComposeでの必要な反映、mount先の実ファイル照合、Producer→Telegram原本→検索を確認する。登録コマンドは自動restartしない。

上限は `min(10, max_projects, floor(max_topics / 5))` Project/Groupで判定する。現在の設定ではG001=10/10、G002=5/10。実装中の20は `rate.maxTokens` / 検索default件数であり、Topic数20上限は確認できていない。`max_topics`を明示的に小さくした設定も尊重し、20 Topicという新ポリシーを勝手に設けない。

「10 Topicを超えると登録不可」と説明しない。10は旧設計KB-0011に由来するProject予算で、Topic数のTelegram制限ではない。`status`はProject数と台帳Topicルート数を別フィールドで示す。現在はG001の台帳50ルート、G002の台帳25ルートであり、Providerの全Topic列挙件数とは区別する。20通/分、1メッセージ4096字、検索20件もそれぞれ別の単位。過去チャットがどの経路を見て誤説明したかは該当ログなしに断定せず、誤った上限説明だけで作業を中断しない。

全Group満杯なら `GROUP_REQUIRED`。実在する新しいTelegram Forum GroupとBotの管理権限を用意し、private requestに `telegram_chat_id`（文字列）, `label`, `max_projects`（1..10）, `max_topics`（5以上）を指定して `plan-group`→`apply` で登録する。Bot APIでGroupを自動作成したり、既存Projectを移したりしない。Group登録はSource段階であり、ProviderのForum/権限確認はprovision時まで未検証。

複数ファイルは一括で原子的に置換できないため、各ファイルのatomic rename前にprivate復旧journalをfsyncする。途中停止なら生存processを確認後 `recover` で未変更/計画一致ファイルのみroll-forwardし、外部変更があれば停止。journalと完了履歴にはprivateなGroup情報/元ファイルを含むのでGit・公開Issueへ載せない。既存provisionと同じ排他lockを使う。クラッシュ由来lockは所有process不在とjournal確認なしに削除しない。Topic作成は保留journalがある間拒否する。

Sourceテスト合格は新Group/新Projectの実Provider追加成功を意味しない。実在する登録対象がないときに架空ProjectやTopicを作って完成証拠にしない。
