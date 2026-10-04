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

### 2026-10-05（統一Development Event Source / P001実ログ最優先反映）

- **Authority:** server-core read-only。Task Packetと補完A–Pを一体として適用。Notion不使用。
- **内容:** 既存Gateway、ZERO Router/Batcher/Meili、会話Collector、Dev KB MVSを再利用する署名付きcanonical event adapter、redacted durable outbox、可視会話projection、明示的Knowledge admissionを追加。Sourceと本番Runtimeを分離。
- **対象:** `seigo-gace/TGserver` (基点 `d9235c558f6d775e566a2885f8f970b303a44d6c`)、`seigo-gace/webhook-gateway` (再利用基点 `5eb227ac087259e9865a01b2bd74663a7bde7f42`, 既存PR #11は未merge)、`seigo-gace/gace-dev-kb` (基点 `9520098d9666bdf33372bcd34f15758bb9c66f01`)。各Source branchは `feat/unified-devlog-20261005`。
- **Source変更:** TGserver内部Webhook/schema/checkpoint、batch receipt/index確認、Python producer/collector、IDE可視message projection、署名・retry・mapping・privacy tests。Gateway opt-in canonical ingressとconflicting duplicate拒否。KB producer/admissionと異なる同一identity recordのcombiner拒否。既存Runtime Producerを一括移行していない。
- **LOCAL_TEST:** TGserver buildと49 tests PASS、最終targeted 8 tests PASS、Python producer/collector 5 PASS、KB 18 PASS、Gateway build・27 files/111 tests・production Docker build・Compose config・high audit (0 vulnerabilities) PASS。既存testsをskip/deleteしていない。
- **Integration:** 隔離PostgreSQL/Redis/Meili＋実Gateway HTTP/outbox/worker→TGadapterでCHAT/Work/Cursor/Codex/Runtimeの5 surface、署名reject、409 conflict、retry、原文一致、event ID検索、redaction PASS。Telegram senderは明示test double。実GitHub relay/PC/MCP/本番canonical adapterのPASSではない。
- **Priority Runtime:** Master指示でTGserver自己ログを最優先化。旧実コンテナstdout 7件をP001既存info/error/warnへ送信し、全7件のflush後receipt・exact hash/message検索を確認。旧Runtimeはmessage ID correlationを保存しない。
- **承認:** Masterが「tgsだけの本番更新・再起動を承認」と明示。GitHub main `d9235c5` のCI SUCCESSを再取得し、確認済みrevisionのみからimageをbuild。未mergeの本Source featureはdeployしていない。
- **Deploy:** 既存Compose project `tgserver`、service `tgs` のみ `up -d --no-deps --no-build tgs`。image `sha256:fd4d3df40a42bd0bcce3e677ed1aa6ae3741847c77eae6aff6c5d31e79ae18ca`。shared checkout `6f1cfca` とdirty live Topicsを上書きせず、image overrideで反映。再起動 `2026-10-04T16:57:53.661589762Z` (UTC)。
- **Runtime確認:** P001 `runtime_started` hash `3c44385c9ccf20a2`、Telegram message ID `19157`、event time `2026-10-04T16:57:54.303Z` / ingest time `.304Z` を検索で確認。health/Topic checksum一致。バックフィル7件の再起動後再送は全件duplicate。
- **Durable evidence:** `/home/admin1/logs/TGserver/deployments/20261005/` にruntime plan、image override、before Topics、redacted入力/検索/receipts確認を保存。今後のCompose再構築は確認済みGitHub source、live Topics保持、当該image overrideを含むRuntime記録を先に照合する。旧shared checkoutからの無条件buildで旧版に戻さない。
- **Documentation Gate:** README=YES、PROJECT_TREE=YES、DESIGN_DELTA=YES、SYSTEM_DOCUMENT=YES、すべて更新。Architecture履歴を削除せず追加。Workspace全体登録/Authority変更=NO。
- **Remaining:** KBの正式Project mappingなし (`UNKNOWN_PROJECT_MAPPING`)。実GitHub relay registration、Gateway source/destination契約・approved secret injection、本番canonical adapter deploy、PC client install、Cursor visible SQLite decoder、Knowledge admission→実MVS/MCP→別Project reuse、process crash checkpoint recoveryは未検証。Telegram ack→checkpoint間のat-least-once gapとcrash lock recoveryはSystem Documentに記載。

#### Task Packet Completion Gate（統一canonical経路の本番判定）

| # | Gate | State | Evidence / limit |
|---|---|---|---|
| 1 | Normal CHAT search | NOT_VERIFIED | signed relay payloadはLAB PASS、実Chat relay未実行 |
| 2 | Work same schema search | NOT_VERIFIED | LAB PASS、実Work relay未実行 |
| 3 | Dev KB PC search | BLOCKED | 正式Project mappingなし、PC未接続 |
| 4 | Cursor / Codex search | NOT_VERIFIED | Source/local capture PASS、実PC経路未実行 |
| 5 | Server Runtime search | NOT_VERIFIED | canonical経路LAB PASS。別のlegacy P001自己ログは本番PASS |
| 6 | Secret redaction measured | PASS | schema/producer/client/Gateway persistence LAB実測 |
| 7 | Gateway/TG stop retry | NOT_VERIFIED | isolated HTTP 503・Telegram障害retry PASS、実停止未実行 |
| 8 | No duplicate event save | NOT_VERIFIED | LAB canonical duplicate PASS、既存P001 7件duplicate PASS、canonical本番未実行 |
| 9 | occurred_at / ingested_at | PASS | LAB原時刻保持/受信時刻分離、P001実Runtime時刻も分離 |
| 10 | Telegram raw / Meili | NOT_VERIFIED | canonicalはtest sender。別のP001 runtime_startedは実ID相関PASS |
| 11 | Git commit / PR evidence | NOT_VERIFIED | admissionコード/testsあり、実admissionへ供給未実行 |
| 12 | FAILED / BLOCKER / REPLAN | NOT_VERIFIED | enum/schema/retrieval LAB PASS、本番未実行 |
| 13 | Session interruption restore | NOT_VERIFIED | SQLite reopen/adapter reconstruction local PASS、実中断未実行 |
| 14 | Completed case → KB | NOT_VERIFIED | evidence admission tests PASS、実事例未投入 |
| 15 | KB MCP retrieval | NOT_VERIFIED | 既存MVS/MCPを維持、今回実検索なし |
| 16 | Cross-project reuse | NOT_VERIFIED | 今回実利用なし |

#### Latest priority checkpoint

Master subsequently deferred detailed verification and prioritized all-topic reflection. Live registry was still the old 5-Project file after image reflection; it was synchronized from the same approved main d9235c5, preserving prior Project entries and all 65 Topics, then tgs restarted within its existing approval. Local Asteria workspace was created from existing repository main 45b139d; its actual creation log reached P007 with Telegram ID 19166. Separate operational Source PR #26 (d5dae0c) extends the existing collector, and is excluded from this canonical source unit. The finite catch-up submitted 6500 preceding-24h records; HTTP accepted does not mean all Telegram flushes completed. The local prototype was moved to archive/2026-10-05/operator-prototypes and is not staged. Final automatic-ingest confirmation obtained ingest_accepted but not ingest_duplicate because self-entry duplicate suppression intentionally prevents recursion. No missing duplicate self-event is claimed PASS.
