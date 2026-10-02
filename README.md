# TGserver — Telegram連携クラウドログストレージサーバー

## 概要

TGserverは、Telegramを永続的なクラウドログストレージとして活用するための自前ログ管理サーバーです。
VPS (Virtual Private Server) は一時的な処理層として機能し、ログの長期保管庫としてはTelegramを利用します。
これにより、柔軟で堅牢なログ管理ソリューションを提供します。

## 設計ステータス

*   **バージョン**: v1.5
*   **ステータス**: 設計確定済み、Phase 2a 実装進行中
*   **親プロジェクト**: LibralCore

### vNext強化Branch（実装進行中・現行Runtime未反映）

`feat/tgserver-vnext-capability-20261002`では、現行main/runtimeを変更せずTGserverの汎用Event / Object / Search / Recovery / Commercial API基盤への強化を設計・実装します。

- 完全追加改善設計: `docs/VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md`
- v1.5/currentとの差分・実装追跡: `docs/VNEXT_DESIGN_DELTA.md`
- Telegram最新Capability監査: `docs/VNEXT_TELEGRAM_CAPABILITY_AUDIT_2026-10-02.md`
- 公開Source/再利用調査: `docs/VNEXT_PUBLIC_REFERENCE_SURVEY_2026-10-02.md`
- API-first初期構成: `docs/VNEXT_BOOTSTRAP_TOPOLOGY.md`
- Commercial API設計: `docs/VNEXT_COMMERCIAL_API_BASELINE.md`
- 外部販売Control Plane境界: `docs/VNEXT_SALES_CONTROL_PLANE_CONTRACT.md`
- Turn/Decision履歴: `docs/VNEXT_DECISION_LOG_2026-10-02.md`

#### vNext実装済みのCorrectness / Reconciliation Foundation

- Operation Ledger state machine
- canonical request hash / idempotency conflict detection
- exact Telegram Locator validation
- PostgreSQL Operation Ledger schema
- PostgreSQL Ledger Adapter（generic SQL executor境界）
- stale `DELIVERING` / `AMBIGUOUS_PROVIDER_ACK` recovery query
- Telegram commit → Derived Indexの順序を強制する`VNextIngestCoordinator`
- ambiguous provider acknowledgement時のno-blind-retry
- Telegram commit済み・Index失敗時のIndex-only retry
- evidence-based `OperationReconciler`
  - explicit `COMMITTED` evidenceだけでTelegram commit確定
  - explicit `NOT_COMMITTED` evidenceだけでretryable化
  - `UNKNOWN` / resolver errorでは状態を推測変更しない
  - concurrent worker更新はCAS raceとして上書きしない
- runtime Secretを読まないPure `ingest/hash.ts`
- focused unit/contract/reconciliation tests

First correctness source SHA `2882598210f43001c9a777416369c5bb9b6106bf` はGitHub Actions `TGS CI` run #39でSUCCESS。
Reconciliation source SHA `6ae1afd5c802548b08b16f03e50ee300cf099dd4` は`TGS CI` run #50でSUCCESS。`npm ci` / `npm test`を含むJob全体がPASSしています。

ただし、**vNextはまだRuntime未接続**です。Concrete PostgreSQL client接続、Migration実行、Telegram Provider/Batcher Commit Receipt Adapter、Concrete Telegram Evidence Resolver、Reconciliation Scheduler、`/v1` API、実Telegram E2E、Benchmark、Handover、切替は未完です。current `/ingest` / user storage runtimeは変更していません。

main merge / Deploy / Runtime switch / 現行Bot・Group変更は行っていません。Draft PR #8で隔離して検証しています。

## はじめに (主要ドキュメント)

TGserverを理解し、利用するために、以下のドキュメントを順に参照してください。

1.  `PROJECT_INDEX.md`
2.  `docs/STRUCTURE.md`
3.  `docs/SPEC_v1.5.md`
4.  `docs/DESIGN_DECISIONS.md`
5.  `AGENT.md`

vNext Branchで作業する場合は上記Current Authorityを読んだ後、`docs/VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md`と`docs/VNEXT_DESIGN_DELTA.md`を追加Authorityとして読みます。

## 重要な固定設定と制約

以下はcurrent v1.5/runtime側の制約です。vNext Target値は実測・Benchmarkなしにこの表へ上書きしません。

| 項目                 | 値                                      |
| :------------------- | :-------------------------------------- |
| TGS支配制約          | 単一グループあたり 20通/分              |
| Telegram message上限 | 4096文字                                |
| G001上限             | 10プロジェクト                          |
| dedup窓              | 24時間                                  |
| Topic形式            | `P001_error` / `P001_warn` / ... (`P001_trace`) |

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

`TELEGRAM_APP_STORAGE_CHAT_ID` は現行ユーザ向けストレージ専用 private Forum グループ ID です。システムログ用の `TELEGRAM_CHAT_ID`（G001 等）とは用途が異なり、severity topic や ingest レーンとは混在させません。現行User Storage経路では `UserStorageService` がこの環境変数を参照します。

現行ユーザストレージは **1 Telegram forum topic = 1 user** をコードで強制します。topic 名は `sha256(userId)` 由来（`U-<先頭16hex>`）で `UserStorageService` が作成・Redis にマッピングします。`storage-registry.json` は system log / ingest 用であり、現行ユーザストレージの topic 解決には使いません。

*   `.env`ファイルはGitリポジトリに含めないでください。
*   Bot Token、APIキー、SSH秘密鍵などの機密情報をコード、ログ、KB（知識ベース）に直接記述しないでください。
*   本番環境へのデプロイは、必ず人間の確認と承認を経てから実行してください。
