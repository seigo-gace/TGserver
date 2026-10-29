# TGS — WORK REPORT（追記専用・上書き禁止）

## 2026-06-19
- **内容:** 設計v1.0→v1.5確定。Phase2a実装着手。
- **変更ファイル:** docs一式 + src/ Phase2a 7 Module
- **結果:** リポジトリ構造確立。コア実装完了（下記PART2）。
- **懸念事項:** GroupScheduler(2b)のS1/S2/S3検証は実装後に実測必須。
- **次回作業:** docker compose up → トピック手動作成 → 疎通テスト。


### 2026-06-20 12:33

- **作業内容:** TGserverをVPSへ配置し、専用Workspaceを作成
- **変更場所:** /home/admin1/projects/TGserver /home/admin1/logs/TGserver /home/admin1/workspace/TGserver.code-workspace
- **結果:** GitHub最新版をcloneし、server-coreとTGserverを同時参照できるWorkspaceを作成
- **懸念事項:** 本番デプロイは未実行。Codex確認後にDocker起動方針を確定
- **次回作業:** VS CodeでTGserver.code-workspaceを開き、Codexへ正本を読ませる


### 2026-06-30

- **作業内容:** Phase 2a実行前監査。Telegram Firstの順序保証、batch失敗伝播、receipts永続化、APIエラー処理、localhost限定Docker構成、依存脆弱性を修正。
- **変更ファイル:** `.dockerignore` / `.env.example` / `Dockerfile` / `docker-compose.yml` / `package.json` / `package-lock.json` / `src/api/server.ts` / `src/ingest/batcher.ts` / `src/ingest/pipeline.ts` / `src/ingest/receipts.ts` / `src/perf/perf.ts` / `src/telegram/client.ts` / `src/telegram/ratelimiter.ts` / `docs/STRUCTURE.md` / `docs/WORK_REPORT.md`
- **結果:** Docker clean build・TypeScript compile成功。依存監査0件。送信成功前にMeiliへ索引しないこと、送信失敗時にreceipt/indexを作らないこと、4096字分割、429 retry_after再試行、`.env`のimage非混入をmock検証済み。Dockerサービス起動と実Telegram疎通は未実施。
- **懸念事項:** `.env` の `TELEGRAM_BOT_TOKEN` と `MEILI_MASTER_KEY` が未設定。`.tgs-state/topics.json` のtopic_idが全て0で未provision。実疎通には管理者による秘密値設定とTelegramトピックID登録が必要。
- **次回作業:** 管理者確認後にDockerサービスを起動し、health / ingest / duplicate / searchの実疎通を行う。


### 2026-06-30（基盤起動）

- **作業内容:** 管理者許可に基づきMeilisearch master keyを生成し、RedisとMeilisearchをDocker起動。
- **変更ファイル:** `.env`（Git除外） / `docs/WORK_REPORT.md`
- **結果:** Redis PING=PONG、Meilisearch health=available、master key認証API正常。両サービスとも127.0.0.1限定公開。
- **懸念事項:** Telegram Bot Token未設定のため、TGS本体起動・Telegramトピック作成・実ingestは未実施。
- **次回作業:** Bot Token設定とBot管理者権限を確認後、5トピック作成、topic_id登録、TGS本体起動、API実疎通を行う。


### 2026-06-30（Phase 2a実稼働開始）

- **作業内容:** Telegram Bot・新規supergroupを検証し、P001のseverity別5トピックを作成。TGS本体を起動して実疎通を実施。
- **変更ファイル:** `.env`（Git除外） / `.env.example` / `.tgs-state/topics.json` / `storage-registry.json` / `docker-compose.yml` / `docs/WORK_REPORT.md` / `/etc/sysctl.d/99-tgserver.conf`
- **結果:** Bot管理者権限とforum有効を確認。P001_error=3 / warn=4 / info=5 / debug=6 / trace=7を登録。health、実Telegram ingest、bulk ingest、duplicate、Meili search、TGS再起動後のdedup復元に成功。Redis / Meilisearch / TGSの3サービス稼働中。
- **懸念事項:** なし。Meilisearch telemetryは無効化し、Redis向け`vm.overcommit_memory=1`を即時・永続設定済み。
- **次回作業:** 実運用ログを接続し、負荷状況を見ながらPhase 2bの着手時期を判断する。


### 2026-06-30（全severity E2Eテスト）

- **作業内容:** 稼働中のPhase 2aに対し、5 severityのTelegram実送信、重複判定、Meili検索、再起動復元を検証。
- **変更ファイル:** `docs/WORK_REPORT.md`
- **結果:** error / warn / info / debug / traceが全件accepted。再送は全件duplicate。Run ID検索は5件一致。TGS再起動後も全件duplicateを維持し、サービスログにエラーなし。
- **懸念事項:** なし。
- **次回作業:** 実運用ログ接続。


### 2026-06-30（IDE会話生ログCollector）

- **作業内容:** Codex / VS Code / Cursor会話の自動全文保存基盤を追加。P002会話Project、Telegram topic、常駐Collector、client inbox、SQLite checkpoint、原文backupを構築。
- **変更ファイル:** `collector/conversation_collector.py` / `docker-compose.yml` / `storage-registry.json` / `.tgs-state/topics.json` / `PROJECT_INDEX.md` / `docs/STRUCTURE.md` / `docs/DOC_INDEX.md` / `docs/SPEC_v1.5.md` / `docs/WORK_REPORT.md`
- **結果:** `P002_conversation_info` (topic_id=16)を作成。既存Codex会話をbackfillし、検出85件とcheckpoint 85件が一致。Telegram / Meili保存、原文backup、client inbox自動取込、Collector再起動時の重複防止を確認。
- **懸念事項:** VS Code Copilot ChatとCursor native Chatの本文はVPS上に存在しないため、利用PC側Collectorの導入が必要。
- **次回作業:** 利用PCのOSに合わせたVS Code / Cursor client Collectorを導入し、実会話をinboxへ転送する。


### 2026-06-30（VS Code / Cursor共通Bridge）

- **作業内容:** Windows / macOS / Linux共通のUI Extensionを実装し、VS Code / Cursorローカル会話artifactをRemote SSH経由でTGserverへ同期するBridgeを構築。
- **変更ファイル:** `clients/ide-conversation-bridge/*` / `collector/conversation_collector.py` / `.gitignore` / `docs/STRUCTURE.md` / `docs/DOC_INDEX.md` / `docs/runbooks/IDE_CONVERSATION_BRIDGE.md` / `docs/WORK_REPORT.md`
- **結果:** VSIXを生成し、G-ACE Workspaceへ配置。SQLite本体・WAL・SHM、chat session JSON、Codex JSONLのhash差分同期を実装。Cursor / VS Code模擬DBからuser/assistant全文を抽出し、P002へのTelegram保存・Meili検索に成功。
- **懸念事項:** UI Extensionは利用PC上で動くため、VS CodeとCursorそれぞれのLocal / UI側へVSIXを1回導入する必要がある。
- **次回作業:** 両IDEへVSIXを導入し、実DB snapshotの到着と自動更新を確認する。


### 2026-06-30（Telegram text-only表示）

- **作業内容:** Telegramに`TGS|` prefixと会話生JSON metadataが表示される問題を修正。
- **変更ファイル:** `src/ingest/batcher.ts` / `AGENT.md` / `AGENTS.md` / `docs/SPEC_v1.5.md` / `docs/WORK_REPORT.md`
- **結果:** Telegram送信直前にJSONのトップレベル`text`だけを抽出し、prefix・metadata・chunk headerを除去。通常ログは本文のみ表示。mockと本番実送信に成功。
- **懸念事項:** なし。Meili、backfill、backup、checkpointの生JSON形式は変更なし。
- **次回作業:** VS Code / Cursor実機Bridge導入後、実会話の表示を確認する。


### 2026-07-01（P002 Astera/V8専用化・batch検証）

- **作業内容:** P001へAsteraログが入る設定を撤回し、既存P002をAstera/V8専用Projectとして全severity対応にした。Telegram batchingの10秒flush・4096文字境界・超過分割をモック実測した。
- **変更ファイル:** `storage-registry.json` / `.tgs-state/topics.json` / `PROJECT_INDEX.md` / `docs/SPEC_v1.5.md` / `docs/WORK_REPORT.md` / Astera v8側TGserver project設定
- **結果:** `P002_conversation_error=100` / `warn=101` / `info=16` / `debug=102` / `trace=103` を登録。TGserver再起動後、5 severityを各1回だけ送信して全件accepted、MeiliでP002・5件一致を確認。mockでは2ログが1投稿、4096文字が1投稿、5000文字が4096+904へ分割された。
- **懸念事項:** 稼働中Asteraコンテナは変更前イメージのため、Astera本体からの常時TGserver送信はまだ開始していない。切替時はP002設定を含む新イメージを使用する。
- **次回作業:** 管理者承認後にAstera本番コンテナを新イメージへ切り替え、P002のみへ送信されることを確認する。


### 2026-07-01（Astera P002本番反映）

- **作業内容:** 稼働中AsteraコンテナをP002固定の新イメージへ1対1で置換し、二重起動なしでTGserver連携を有効化。
- **変更ファイル:** Astera `docker-compose.yml` / runtime image（TGserver側の追加コード変更なし）
- **結果:** Asteraは1コンテナのみ稼働、health正常、`ASTERA_TGS_PROJECT_ID=P002`を確認。起動ログ4件がP002へ入り、切替後のP001 Asteraログは0件、outboxは送達後0件を確認。
- **懸念事項:** P001に過去の検証ログは残るが、Telegram原本のため削除・再送は行わない。
- **次回作業:** P002の流量と10秒batch効率を実運用で監視する。

### 2026-10-05 all-log reflection priority

Master deferred detailed verification and prioritized topic reflection. Reused ZERO registry, provisioned Topics, existing collector, raw flush receipts and redaction. Corrected stale live registry from 5 to 13 Projects using approved main revision d9235c5 and approved tgs restart; no topic creation. Created local Asteria workspace from existing GitHub repository, logged actual workspace creation to P007 (Telegram ID 19166). Captured/submitted 6500 operational stdout records from the preceding 24h; accepted records are pending raw flush, not delivery PASS. Prepared opt-in continuous stdout adapter in the existing collector; activation awaits exact-SHA approval. README/tree/system docs updated; design delta appended without deleting history. Detailed failure/regression/central-reader verification deferred.

### 2026-10-05 approved existing-collector reflection

- Master explicitly approved the pending Collector update/socket connection request. Selected GitHub Source d5dae0cfd7aa47494b37918bd9a624e690d96a10, PR #26 exact-head CI SUCCESS, remote branch SHA and every extracted collector blob verified before reflection.
- Preserved existing conversation checkpoint using consistent SQLite backup; atomically imported all 6500 catch-up records into the existing collector state. No existing state file overwritten.
- Recreated only conversation-collector with the prepared immutable Source mount and Docker socket group 988. Existing state, inbox, Codex sources and residency preserved. No main merge.
- Minimal activation evidence at 2026-10-05T01:43:01Z: running container, 22 active cursors, 17147 captured records, 6800 HTTP-accepted, 6615 Telegram flush-confirmed (including new continuous records). HTTP acceptance remains pending raw persistence. Backlog continues; these are timestamped observations, not full delivery or coverage claims.
- TGserver container ID and Topics SHA256 unchanged across the operation. Asteria workspace/Project creation log remains P007 message ID 19166; its translation application is not activated.
- Documentation gate: README=YES updated; Project tree=NO (structure unchanged from implementation); Design delta=NO (approved existing design activation); System document=NO (contract unchanged); Work report appended. Detailed failure/regression/central-reader checks deferred by Master.
- Runtime evidence and override: /home/admin1/logs/TGserver/deployments/20261005/. Pending outbox records retained.


## 2026-10-07 — PR #26 currentization and operational accuracy

Merged current origin/main normally into the existing feature branch, retaining
P014 registry/Reader mapping. Reused the existing forwarder and finite catch-up;
added native severity priority, sample-scoped prefix policy, stream provenance
and stream-aware identity. Existing queue/receipts and conversation logic remain.
Updated README/tree/appended design delta/system contract and CI regression hook.
Local focused Python tests: 8 PASS. Runtime activation of this PR is not approved;
main merge and deployment remain separate gates. Gateway P014 destination URL
and Access credentials are missing in current live environment, so real PC→P014
E2E cannot yet be declared PASS.

## 2026-10-07 — Canonical Development Event clean currentization

- **作業内容:** 競合した旧PR #45をそのままMergeせず、Current main `bd70e2cf8c89cc14e3b0fd67728badde552177de` 上へIssue #44固有のCanonical Development Event v1 Adapter/Auth/Test/Docsだけをclean rebase。P014、User Storage、Server Log forwarder等の後続main変更を保持した。
- **Source:** `POST /internal/development/events`、専用Bearer Contract、Canonical Schema / event_id / Repository+stream中央Mapping / Redis idempotency / raw Telegram delivery完了境界を移植。
- **維持:** legacy `/ingest` / `/ingest/bulk` non-blocking semantics、Telegram raw authority、Meili rebuildable index、P014 Registry/Reader、既存User Storage Lane。
- **Runtime:** Production deploy / Secret投入 / Provider mutation / live E2Eは未実行。Source/CIとRuntimeを分離する。
- **次:** clean branch CI → Fresh review → Current main反映可否判断 → Webhook Gateway / DevLog Relay / Runtime E2Eの次Change Unit。

## 2026-10-07 — DevLog producer Internal Event API currentization

- **作業内容:** 既存`collector/devlog_producer.py`のSQLite durable outbox/redactionを保持し、旧Generic HMAC送信をGateway Generic Internal Event APIへcurrentize。
- **固定Mapping:** `eventId=event_id` / `eventType=gace.development.event.v1` / Consumer設定`sourceId` / `destinationId=tgserver-development-events` / `time=occurred_at` / `data=Canonical Event`。
- **安全境界:** producer-side Canonical validation、fixed Gateway path、fixed destination、Bearer token、fixed User-Agent、202 durable receipt確認、TGserver direct fallbackなし。
- **Test:** `collector/test_devlog_producer.py`を追加しTGS CIへ組込み。
- **Runtime:** Gateway/TGserver Sourceはmain反映済みだが、Producer runtime config / Secret injection / live Canonical E2Eは未実行。

## 2026-10-29 JST — ZERO onboarding and operational log recovery

Master commissioned verification of GPT-authored registration/topic rules and actual operation. Preserved the staged live registry, all existing physical IDs, private backups and other worktrees. Verified 75 live routes, G001 10/10 and G002 5/10; P015 existing canary has same-event index/message correlation. Found stale prohibition/readiness docs and an image-embedded Repo map missing P015. Added read-only onboarding audit, capacity/alias/prefix checks and explicit Compose Repo-map residency. New registration must qualify Source, loaded Runtime, Producer and raw/search independently.

Found the live collector stopped delivery after an absent legacy container. Isolated per-source capture failures; retained failed cursors; added archived flush-receipt readback and indexed confirmation; explicitly enrolled existing ai-core-model-gate=P009. Existing queue/history/identities are retained. Provisioner now locks concurrent writers, atomically fsyncs state and journals uncertain Provider results instead of blindly retrying/recreating topics.

Validation: canonical npm test passed; 10 forwarding regressions (including bounded admission) and 11 producer regressions passed. Live code `9d0022e` reflected through the existing Compose collector, with Repo-map bind on the unchanged TGS image. P015 canonical event and a retained P010 system event both have same-event flush-receipt/search/message correlation. Current #50 records final Source/CI/Runtime and remaining catch-up/PC gates. No new Group/Topic, automatic AI reviewer, model invocation, delegation or Notion duty was added.

## 2026-10-29 JST — continued ZERO outbox improvement

Master asked to continue improvement. Fresh live inspection found confirmed
records increasing to70k, but latest submitted event time still October6 while
new October29 records waited. Preserved original queue/topic registry and source
identities; changed only the existing producer's bounded admission selection.
Added recent/history sharing, per-Project rotation and durable scheduling state,
plus metadata-only operational status. Prior catch-up and source capture remain.
Boundary regressions cover sparse-Project starvation, fresh event admission,
small-batch/restart fairness, no row deletion, and status privacy/failure state.
Production proof and exact CI/Source/Runtime are recorded in owning Current#50.

Verification continuation: real-outbox snapshot selection completed in4ms for
100 rows (20 recent/80 historical, all8 queued Projects), without a live write
or ingest call. CI #40796751308 passed114 tests. Runtime Source/mount parity,
unchanged registry/topic state/staged blob and health were read back. A retained
October29 P013 event previously unsent now has a post-flush receipt and same-event
search/message correlation. P004/P010 recent records were accepted in the same
run but await their own raw confirmation; do not infer their success from P013.

## 2026-10-29 JST — structural system-log review

Master requested reviewing accumulated fixes and preventing repeated divergence.
Found a duplicate unlimited sender in finite backfill, no shared SQLite ownership,
all-or-nothing handling of mixed bulk responses, repeat archive scans/confirmed
row rewrites and selected-only Repo map validation. Unified the finite CLI with
the existing engine, separated capture/confirm/submit, added single-owner locking,
per-item acceptance/backoff and append-only receipt caching, and audited all map
entries. Consolidated the current forwarding contract; preserved dated history,
queue payloads/cursors/IDs, Live Topics and Source/Runtime separation. Validation
and bounded live reflection/readback are recorded in owning Current#50.

## 2026-10-29 JST — central registration and Group growth administration

Master clarified that twenty was an apparent implementation limit, not a requested
new policy. Scoped inspection found rate.maxTokens=20 and search default=20, while
current registry uses ten projects per Group. Added explicit plan-project,
plan-group, apply and recover; identity/capacity/SHA/locking/journal safeguards;
coordinated registry, labels, Reader map and optional system sources. Existing
Topic state remains untouched. Added provision pending-journal refusal and
server-core routing documentation. New registration, full-group and interruption
behavior is fixture-qualified; real new Groups/Projects are not invented for
verification. Exact Source, CI and live readback results are recorded in Current#50.

Private registration journals, atomic temporary files and completed recovery records
are excluded from Git by the explicit registration-transaction.json* ignore rule.

## 2026-10-29 JST — unify Topic registration and live reflection

Master requested a single reliable server-core entry and rules that prevent
missing/duplicate Project numbers and Topic IDs. Added lookup, private durable
workflow provenance, register/register-group orchestration, guarded Compose
reflection/rollback and hashes from the actual running process. Extended whole-map
audit to reject repository casing aliases. Authority remains the existing five
owner files; operation records and runtime backups are evidence only. Focused
fault tests cover repeated execution, interruption after Source apply, retry after
reflection failure, missing historical routes and unrelated env/mount drift.
Final CI, image and real Host acceptance are recorded in Current#50.

Live acceptance: health now reports matching hashes of the actual loaded Registry,
Topics and Reader map. Collector's loaded manifest also matches. Fifteen Projects
and seventy-five Topic routes resolve through server-core lookup with existing
authority files. Repeating P015 register twice and registering existing G001/G002
through the unified path returns verified/no recreation; Group checks use real
read-only Forum/Bot permission calls. All identity-file hashes and the staged
Topics blob remain unchanged. Only tgs was recreated for the health enhancement;
collector/Redis/Meili remained resident. New physical Project/Group creation is
fixture-qualified, not invented in production. Producer E2E and catch-up remain
separate. Implementation CI at484b874: Node105 + existing Python30 + admin Python14
=149 PASS; server-core owner-router tests4 and all four CI workflows PASS.
