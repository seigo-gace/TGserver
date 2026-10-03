# TGserver — Telegram連携クラウドログストレージサーバー

## 概要

TGserverは、Telegramを永続的なクラウドログストレージとして活用するための自前ログ管理サーバーです。
VPS (Virtual Private Server) は一時的な処理層として機能し、ログの長期保管庫としてはTelegramを利用します。
これにより、柔軟で堅牢なログ管理ソリューションを提供します。

## 設計ステータス

* **バージョン**: v1.5
* **ステータス**: 設計確定済み、Phase 2a 実装進行中
* **親プロジェクト**: LibralCore

### vNext強化Branch（実装進行中・現行Runtime未反映）

`feat/tgserver-vnext-capability-20261002`では、現行main/runtimeを変更せずTGserverの汎用Event / Object / Search / Recovery / Commercial API基盤への強化を設計・実装します。

- 完全追加改善設計: `docs/VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md`
- v1.5/currentとの差分・実装追跡: `docs/VNEXT_DESIGN_DELTA.md`
- Telegram最新Capability監査: `docs/VNEXT_TELEGRAM_CAPABILITY_AUDIT_2026-10-02.md`
- 公開Source/再利用調査: `docs/VNEXT_PUBLIC_REFERENCE_SURVEY_2026-10-02.md`
- API-first初期構成: `docs/VNEXT_BOOTSTRAP_TOPOLOGY.md`
- Commercial API設計: `docs/VNEXT_COMMERCIAL_API_BASELINE.md`
- 外部販売Control Plane境界: `docs/VNEXT_SALES_CONTROL_PLANE_CONTRACT.md`
- Bot Credential Runtime Wiring: `docs/VNEXT_CREDENTIAL_RUNTIME_WIRING.md`
- Turn/Decision履歴: `docs/VNEXT_DECISION_LOG_2026-10-02.md`

#### vNext実装済み・CI検証済みのFoundation

Correctness / Reconciliation:

- Operation Ledger state machine
- canonical request hash / idempotency conflict detection
- exact Telegram Locator validation
- PostgreSQL Operation Ledger schema + generic SQL adapter
- stale `DELIVERING` / `AMBIGUOUS_PROVIDER_ACK` recovery query
- Telegram commit → Derived Index順序を強制する`VNextIngestCoordinator`
- ambiguous provider acknowledgement時のno-blind-retry
- Telegram commit済み・Index失敗時のIndex-only retry
- Provider Receipt Store / Hosted Event Committer
- evidence-based `OperationReconciler`
- receipt/evidence resolver + Reconciliation Worker foundation

Durable Routing / Provisioning / Group Catalog:

- PostgreSQL Routing Registry (`migrations/0003_vnext_routing_registry.sql`)
- Route → Group Pool → Group → Topic Generationのdurable state
- successor generation reservation / activation / old-generation seal
- competing reservationをDB lock/CASで排他
- Topic Provision Attempt Journal (`migrations/0004_vnext_topic_provision_attempts.sql`)
- Topic作成前のProvider/Bot/Chat/Topic snapshot
- explicit `NOT_COMMITTED`だけ再作成可能
- ambiguous provider outcomeはblind retryせず停止
- Telegram Topic作成済み・DB activation失敗時はactivation-only retry
- `migrations/0006_vnext_group_catalog.sql`でstable `group_key`を追加
- one Telegram `chat_id` = one durable Group recordをDB unique indexで強制
- `PostgresGroupCatalog`でPool/Groupのidempotent registrationとexplicit activationを実装
- registration時に`ACTIVE`を直接指定してverification lifecycleを飛ばすことは禁止
- `migrations/0014_vnext_group_bot_verifications.sql`でBot×Group capability evidenceをDurable化
- Group activationはCaller指定の必須Bot全てについて、現在のchat identity / Forum / Topic管理 / Delete権限Evidenceが揃い、Provider/BotがACTIVEである場合だけ許可
- Tenant / Namespace / Entitlement lifecycleをDurable Control Storeへ追加
- Route registrationは`READ_ONLY`から開始し、ACTIVE Tenant / Namespace / Pool確認後だけ明示activation可能
- Object→logical Route bindingを`migrations/0013_vnext_object_route_bindings.sql`でdurable化し、物理Telegram配置をCallerへ露出しない
- `migrations/0016_vnext_replica_target_routes.sql`でPrimary Route + `target_class` →既存Target Routeの明示BindingをDurable化
  - PrimaryとTargetが同一Group Poolなら登録・解決をfail closed
  - Coreは`TGS-VN-REPLICA-01`等の具体Group名やTopic名をhardcodeせず、通常Routing Registryへ委譲

Placement / Provider-Bot Pool / Scheduler:

- measured-pressure Group Placement strategy
- unhealthy/write-disabled/cooldown/missing-measurement hard exclusion
- benchmark-derived scorer注入。weight/thresholdはSourceへ推測固定しない
- deterministic `shard_key -> group_id` tie-break
- Provider / Bot Slot / Group-Bot Assignment Registry (`migrations/0005_vnext_provider_bot_registry.sql`)
- raw Bot Token非保持。`credential_ref`のみdurable storeへ保持
- Provider capability schema + revision CAS
- verified Provider activation / active Provider前提のBot activation
- Bot cooldown / health evidence
- eligible Bot Slot query
- measured Bot Selection / Provider Pool Event Committer
- Provider→Bot→Group→Class→TenantのHierarchical Admission
- injected budget policy、Telegram `retry_after` cooldown、atomic admission
- FIFO + injected age boostのstarvation-resistant Work Queue
- blocked tenant/class/groupが無関係Workをhead-of-line blockしないQueue scan
- Object writeもexact resolved Group内でmeasured Bot選択とAdmissionを通す
- Replica repairも既存Bot Pool選択を`REPLICA` operation classで再利用し、Chunk bytesを満たすupload capabilityがないBotは除外
- 既存Object read/deleteはdurable Locatorに記録済みの元Provider/Botを解決し、別Botへ勝手に再選択しない

Credential / Telegram Bootstrap:

- durable Provider/Bot Registryはraw Bot Tokenを保存せずopaque `credential_ref`だけ保持
- Credential resolverは論理Credential Refから明示Bindingだけを解決し、Registry値から任意Environment Secretを参照できない
- Hosted Bot API `sendMessage` concrete transportを実装し、timeout / 429 retry_after / invalid receipt / network ambiguityを分類
- Hosted Forum Topic CreatorをTopic Provision Journalへ接続し、Topic作成の不明結果をblind retryしない
- Hosted Object transportは`sendDocument` / `getFile` / file download / `deleteMessage`を実装
- `.env.example`にはvNext Bot Keyの空欄とBindingだけを記録し、Secret実値をRepositoryへ保存しない
- vNext Bot A/Bの実TokenはVPS側へ登録済み、Telegram `getMe`で両方verify済み。Legacy `TELEGRAM_BOT_TOKEN`は変更していない
- vNext 7 Forum Supergroupは作成済み
- Bot A/B × 7 Group = 14 bindingすべてでTitle / Forum / Admin / Topic管理 / Delete権限をread-only実測しPASS
- Group chat IDと論理keyは`docs/VNEXT_BOOTSTRAP_TOPOLOGY.md`にBootstrap Evidenceとして記録
- safe Bootstrap Registrarと`POST /v1/admin/bootstrap/register` source boundaryを実装。Provider/Bot/Pool/GroupをVERIFYING登録するだけでActivationは行わない
- Telegram resource verificationは完了したが、実Control Store population / route activation / production traffic切替は未実行

Native Object / Replica / Cache Foundation:

- Manifest v2 strict parser/serializer
  - whole-object / per-chunk checksum
  - direct / chunked layout
  - structured locator
  - encryption profile / key IDだけを保持
- Durable `Object / ObjectVersion / Chunk` metadataとatomic visibility
- crash-safe Object chunk attempt journal。結果不明のUploadはblind retryしない
- crash-safe Object delete attempt journal + tombstone/finalize lifecycle
- Native Object write coordinator
  - durable Object→Route binding
  - Operation Ledger + Chunk Journal
  - capability-driven direct/chunk planning
  - Telegram upload後に全Chunkが証明済みの時だけVersionをcommit
- Native Object read coordinator
  - Manifestに記録されたChunkだけをdownload
  - per-chunk bytes/hashとwhole-object bytes/hashを再検証
  - bounded ordered parallel read + byte range
- Native Object delete coordinator
  - per-chunk physical deleteをJournal化
  - unknown outcomeはblind repeatしない
  - replica未retire時はlogical finalizeを拒否
- L1 memory / L2 filesystem rebuildable cache foundation。CacheはAuthorityにしない
- Durable Replica metadata/integrity lifecycle (`STAGING → HEALTHY → DEGRADED → REPAIRING → HEALTHY`)
- HEALTHY Replica read viewとPrimary-first verified Replica failover
- read時に壊れた/不一致Replicaをdurable `DEGRADED`へ落として次のHEALTHY copyへFailover。CallerのRange指定エラーはReplica故障扱いしない
- crash-safe Replica repair scheduler
  - `DEGRADED → REPAIRING`をatomic claimし、多重Workerによる同一copy再生成を防止
  - explicit `NOT_COMMITTED`だけ自動Retry対象へ戻し、ambiguous physical outcomeはQUARANTINED
- stale `REPAIRING`はEvidence-only Reconcilerで復旧し、新しいphysical copyをblind再実行しない
  - proven NOT_COMMITTED → DEGRADED
  - proven COMMITTED → Chunk evidenceを保存してHEALTHY
  - ambiguous → QUARANTINED
  - Evidence provider unavailable → REPAIRINGを保持
- `migrations/0015_vnext_replica_repair_attempts.sql`でRepair世代とChunk単位のDurable Repair Journalを追加
  - `HEALTHY → DEGRADED`の新しい障害ごとに`repair_generation`を進め、過去の修復証拠を次回障害へ再利用しない
  - Telegram copy前に`REQUESTED`を永続化し、copy後はLocator receiptを直ちに`COMMITTED`として保存
  - explicit `NOT_COMMITTED`だけ再送可能。`REQUESTED` / `AMBIGUOUS`はblind recopyしない
  - 初回選択したTarget Group / Provider / Bot / Chat / TopicをJournalへ固定し、NOT_COMMITTED retryで別Targetへ勝手に移動しない
- Canonical Primary Chunkを修復Sourceとして読み、bytes/SHAを検証してからTelegramへcopyする`TelegramReplicaRepairMaterializer`を実装
- `DurableTelegramReplicaRepairTargetResolver`で明示Target Route→通常Route Resolver→measured Bot Pool→`REPLICA` Scheduler classへ接続
- stale RepairはCurrent generationのJournalだけを読み、COMMITTED証拠を実Downloadしてbytes/SHA確認してから復旧する`JournalReplicaRepairEvidenceResolver`を実装
- 上記Materializer / Target Resolver / Evidence ResolverはSource・Unit・実PostgreSQL Gateまで検証済み。実Telegramでのend-to-end repairはまだ未実行
- Locator read/delete transport resolverは元Provider/BotのACTIVE/DRAININGを利用し、RETIRED/QUARANTINEDやcooldown resourceをfail closed
- `VNextNativeObjectRuntime`でregister/write/read/deleteを一つのtransport-neutral実行境界へ統合
- `GatedVNextRuntime`はEventとNative Object operationを同じdefault-OFF isolated gate配下でのみ実行する

Generic Event / API / Search Foundation:

- vNext Event Coreはlegacy/Consumer固有`project_id`に依存しない
- Event identity / derived index documentはgeneric `tenant_id / namespace_id / route_key`を使用
- `/v1/events` source boundaryを実装
  - Bearer scoped API credential (`event:write`)
  - `Idempotency-Key`必須
  - Tenant / Namespaceはcredential principalから固定しCaller上書きを拒否
  - Event classは`EVENT_HIGH` / `EVENT_NORMAL`だけを許可
  - normal responseへraw Telegram Locatorを露出しない
  - retry/reconciliation状態をHTTP semanticsへ明示変換
- `/v1/objects` Native Object Data API source boundaryを実装
  - logical Object registration
  - binary write
  - byte-range read
  - idempotency-protected delete
  - `object:read` / `object:write` scope
  - Caller supplied max-object policy
  - normal responseへraw Telegram locatorを露出しない
- `/v1/control/*` source boundaryを実装
  - Consumer/Sales固有AuthをCoreへ埋めず、別Control-plane authorizerを注入
  - Tenant / Namespace / Entitlement / Route / API Credential lifecycle
  - `POST /v1/control/replica-targets`でPrimary Route + target class →Target RouteのBindingをregistration-onlyで作成
  - Replica Target登録は専用`replica-target:provision`認可を要求し、Group/Chat等の物理配置やActivationを応答へ露出しない
  - API Credential issueはSecretを一度だけ返し、Durable StoreにはHMAC verifierのみ保存
  - API Credential revoke primitiveを実装
  - Control responseにもTelegram物理配置を露出しない
- `/v1/admin/bootstrap/register` source boundaryを実装
  - Admin AuthorizerをControl/Data認証から分離
  - registration-onlyで、verification/activationを暗黙実行しない
  - normal responseへCredential Ref/Secretを露出しない
- `/v1/admin/topics/provision` source boundaryを実装
  - 専用`topic:provision`認可から既存`TopicProvisioner`へ接続
  - Topic Provision Journal/no-blind-retryを迂回せず、NOT_COMMITTED/AMBIGUOUS結果を明示
  - 実Telegram Topic作成をこのSource検証では実行していない
- `/v1/search` + vNext Meili Event Index Adapterを実装
  - filter dimensionはTenant / Namespace / Route / Severity / Timestamp
  - Consumer `project_id`とTelegram physical locatorをDerived Indexへ混入させない
  - guessed batching thresholdは持たずCorrectness-firstで単一document書込

Migration / Runtime Isolation Foundation:

- PostgreSQL migration runnerを実装
  - single-session transaction
  - advisory lock
  - migration checksum fence
  - database-ahead拒否
  - failure rollback
- generic PostgreSQL Pool→`SqlExecutor` adapter boundaryを実装。実production `pg` package/client compositionはまだ未接続
- vNextはdefault OFF
- `TGS_VNEXT_RUNTIME_ENABLED=1`かつ`TGS_VNEXT_RUNTIME_PROFILE=isolated`だけが現時点の有効化条件
- disabled時はcomponent factoryを呼ばず、PostgreSQL / Telegram / Meili / Credential / Worker timerへ触れない
- explicit start/stop/readiness/Event/Native Object lifecycle
- `CompositeVNextRuntimeWorker`でOperation Reconciliation / Replica Repair / stale Replica Evidence Reconciliationを一つのRuntime Workerとしてstart/stop可能
  - Worker途中start失敗時は既に開始したWorkerをreverse rollback
  - concrete Production component factoryへの接続はまだ未実施
- Canonical `/v1` Data / Control / Admin / Operational Router compositionを実装
- Legacy `/ingest`と現行internal storage routeはvNextへ未切替
- `/v1/*`はSource/Contract/isolated runtime boundaryまで実装済みだが、Production HTTP Runtimeには未mount

#### 実PostgreSQL / CI検証

GitHub Actionsではephemeral PostgreSQL 16を起動し、Unit/Regressionに加えて実DB Integration Gateを実行します。

実DBで確認済み:

- routing resolve / successor reservation / idempotent replay
- competing successor reservationの排他
- generation activation / old generation seal / thread-id mismatch rejection
- Topic Provision JournalのNOT_COMMITTED retry / CREATED evidence / reconciliation candidate
- Provider/Bot capability・activation・Group assignment・cooldown exclusion
- logical `group_key` registration / replay / explicit activation
- duplicate Telegram `chat_id`のdurable registration拒否
- Bot×Group verification evidenceと、必須Bot evidence不足時のGroup activation拒否
- Durable Object/ObjectVersion/Chunk metadata
- Replica create/verify/degrade/repair/reverify integrity lifecycle
- Replica repair queueのatomic claim / retryable / quarantine / stale REPAIRING分離
- Repair JournalのCOMMITTED receipt永続化と、`repair_generation`による旧障害証拠の次回障害からの隔離
- Replica Target Route Bindingのsame-pool拒否、別Pool Active Target解決、Target Group Snapshot永続化

Latest verified Source boundary: `ed2d42ab610419a7f54a5bbe14de37b519dd04c6`

GitHub Actions `TGS CI` run #194: **SUCCESS**。
`npm ci` / build / strict TypeScript / Unit・Contract・Regression / ephemeral PostgreSQL 16 integrationを含むGateがPASSしています。

#### vNextでまだ未完のもの

**vNextはProduction Runtimeへ未接続です。** 現在の主な残作業:

- production用Concrete PostgreSQL package/client/connection pool runtime wiring
- Production component factoryへReplica recovery worker bundleを実接続
- production migration execution / rollback rehearsal
- verified 7 Group / 2 BotをControl Storeへ登録するactual bootstrap execution
- Group Pool割当、Provider/Bot capability evidenceのactual registration、Bot×Group verification evidence投入とRegistry activation
- Replica Target Route/Binding/Topic Generationのactual Control Store設定と明示activation
- guarded Production `/v1` mount/runtime composition
- Local Bot API concrete provider
- concrete Telegram Provider Evidence Resolver runtime wiring
- real isolated Telegram vNext Event/Object E2E / failure injection / recovery drill
- real isolated Telegram Replica repair end-to-end self-heal / crash recovery drill
- concrete Redis/NVMe cache composition
- reindex/restore operational path
- S3/WebDAV adapter
- metrics/operator surfacesの完成
- benchmarkからGroup/Bot/Schedulerのweight・threshold・budgetを確定
- Security/License Release Gate / Handover / cutover approval

main merge / Deploy / Runtime switch / Production Migration / Production Route activation / 現行Bot・Group変更は行っていません。vNext専用Bot Secret登録と隔離Forum Group作成・read-only capability確認だけをMaster操作境界で実施し、Draft PR #8でSourceを隔離して検証しています。

## はじめに (主要ドキュメント)

TGserverを理解し、利用するために、以下のドキュメントを順に参照してください。

1. `PROJECT_INDEX.md`
2. `docs/STRUCTURE.md`
3. `docs/SPEC_v1.5.md`
4. `docs/DESIGN_DECISIONS.md`
5. `AGENT.md`

vNext Branchで作業する場合は上記Current Authorityを読んだ後、`docs/VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md`と`docs/VNEXT_DESIGN_DELTA.md`を追加Authorityとして読みます。

## 重要な固定設定と制約

以下はcurrent v1.5/runtime側の制約です。vNext Target値は実測・Benchmarkなしにこの表へ上書きしません。

| 項目 | 値 |
| :--- | :--- |
| TGS支配制約 | 単一グループあたり 20通/分 |
| Telegram message上限 | 4096文字 |
| G001上限 | 10プロジェクト |
| dedup窓 | 24時間 |
| Topic形式 | `P001_error` / `P001_warn` / ... (`P001_trace`) |

**注意**: 旧案の`30 ops/sec`支配設計、`50プロジェクト`、`P001_logs_error`は現在使用されていません。

## ローカル環境での起動

### Docker Compose（正規・本番必須）

本番・常駐運用は Docker Compose のみです。ホストの `npm run start` / systemd 常駐は開発検証以外では使用しません。

```bash
docker compose up -d --build
curl http://127.0.0.1:3000/health # 起動確認
```

### Node.js（開発・検証用のみ）

```bash
cp .env.example .env
npm install
npm run build
TGS_ALLOW_HOST_START=1 npm run dev
```

`npm run start` は Docker 外では本番常駐として拒否されます。ホスト上での短時間検証のみ `TGS_ALLOW_HOST_START=1 npm run start` を使用してください。

## セキュリティと運用に関する注意

以下はcurrent実装の互換境界です。vNext CoreではConsumer固有モデルを汎用Tenant / Namespace / Routeへ置き換えるTarget Designですが、完成・Migration承認前にcurrent経路を削除しません。

`TELEGRAM_APP_STORAGE_CHAT_ID` は現行ユーザ向けストレージ専用 private Forum グループ ID です。システムログ用の `TELEGRAM_CHAT_ID`（G001 等）とは用途が異なり、severity topic や ingestレーンとは混在させません。現行User Storage経路では`UserStorageService`がこの環境変数を参照します。

現行ユーザストレージは **1 Telegram forum topic = 1 user** をコードで強制します。topic名は`sha256(userId)`由来（`U-<先頭16hex>`）で`UserStorageService`が作成・Redisにマッピングします。`storage-registry.json`はsystem log / ingest用であり、現行ユーザストレージのtopic解決には使いません。

* `.env`ファイルはGitリポジトリに含めないでください。
* Bot Token、APIキー、SSH秘密鍵などの機密情報をコード、ログ、KB（知識ベース）に直接記述しないでください。
* vNext Provider/Bot Registryへ保存するのはCredentialの論理参照IDだけで、Secret実値または任意Environment Variable名は保存しません。
* vNext専用Bot Tokenの実値はVPS上のSecret領域だけに置き、Repositoryでは許可済みlogical credential referenceとRuntime Bindingだけを扱います。
* 本番環境へのデプロイは、必ず人間の確認と承認を経てから実行してください。
