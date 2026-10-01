# TGserver — Telegram連携クラウドログストレージサーバー

## 概要

TGserverは、Telegramを永続的なクラウドログストレージとして活用するための自前ログ管理サーバーです。
VPS (Virtual Private Server) は一時的な処理層として機能し、ログの長期保管庫としてはTelegramを利用します。
これにより、柔軟で堅牢なログ管理ソリューションを提供します。

## 設計ステータス

*   **バージョン**: v1.5
*   **ステータス**: 設計確定済み、Phase 2a 実装進行中
*   **親プロジェクト**: LibralCore

## はじめに (主要ドキュメント)

TGserverを理解し、利用するために、以下のドキュメントを順に参照してください。

1.  `PROJECT_INDEX.md`
2.  `docs/STRUCTURE.md`
3.  `docs/SPEC_v1.5.md`
4.  `docs/DESIGN_DECISIONS.md`
5.  `AGENT.md`

## server-core Workspace Integration

TGserver is a **Project Integration service** for the G-ACE Workspace. It is not implemented inside `server-core`.

The common adoption contract is maintained by `G-ACE-inc/server-core/docs/PROJECT_INTEGRATION_RULES.md`. Project-specific TGserver implementation, topic behavior, storage behavior, tests, and runtime operation remain owned by this repository.

Project integration details and verification boundary are recorded in `docs/SERVER_CORE_INTEGRATION.md`.

Do not place Secret / Token values in this repository's integration documentation.

## 重要な固定設定と制約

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

`TELEGRAM_APP_STORAGE_CHAT_ID` は Astera App のユーザ向けストレージ専用 private Forum グループ ID です。システムログ用の `TELEGRAM_CHAT_ID`（G001 等）とは用途が異なり、severity topic や ingest レーンとは混在させません。Astera App から TGserver 経由でユーザーストレージを扱う際は `UserStorageService` がこの環境変数を参照します。

ユーザストレージは **1 Telegram forum topic = 1 user** をコードで強制します。topic 名は `sha256(userId)` 由来（`U-<先頭16hex>`）で `UserStorageService` が作成・Redis にマッピングします。`storage-registry.json` は system log / ingest 用であり、ユーザストレージの topic 解決には使いません。

*   `.env`ファイルはGitリポジトリに含めないでください。
*   Bot Token、APIキー、SSH秘密鍵などの機密情報をコード、ログ、KB（知識ベース）に直接記述しないでください。
*   本番環境へのデプロイは、必ず人間の確認と承認を経てから実行してください。
