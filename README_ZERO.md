# TGserver ZERO — Existing legacy Runtime / Master専用Group

## 概要・Scope

TGserver ZEROは、Master専用の既存Development / Server Log Groupとcurrent v1.5 Runtimeだけを指します。

既存v1.5 RuntimeはTelegramを永続的なクラウドログストレージとして利用し、VPSは一時的な処理層、Meilisearchは再構築可能な検索Indexとして使います。

このREADMEへTGserver vNextの`/v1/*`、PostgreSQL、Routing Registry、Group Pool、vNext Bot / Group等を記載しません。

## 設計ステータス

- **バージョン**: v1.5
- **ステータス**: 設計確定済み、Phase 2a実装系
- **親プロジェクト**: LibralCore

## 主要ドキュメント

1. `PROJECT_INDEX.md`
2. `docs/STRUCTURE.md`
3. `docs/SPEC_v1.5.md`
4. `docs/DESIGN_DECISIONS.md`
5. `AGENT.md`

## 重要な固定設定と制約

| 項目 | 値 |
|---|---|
| TGS支配制約 | 単一グループあたり20通/分 |
| Telegram message上限 | 4096文字 |
| G001上限 | 10プロジェクト |
| dedup窓 | 24時間 |
| Topic形式 | `P001_error` / `P001_warn` / ... / `P001_trace` |

旧案の`30 ops/sec`支配設計、`50プロジェクト`、`P001_logs_error`はCurrent ZEROでは使用しません。

## Current legacy API

- `GET /health`
- `POST /ingest`
- `POST /ingest/bulk`
- `POST /search`

## Current storage boundary

- Telegram: durable raw-log authority
- Meilisearch: rebuildable search index
- Redis: dedup / hot state
- Production常駐: Docker Compose

## ローカル環境での起動

### Docker Compose（正規・本番必須）

本番・常駐運用はDocker Composeのみです。ホストの`npm run start` / systemd常駐は開発検証以外では使用しません。

```bash
docker compose up -d --build
curl http://127.0.0.1:3000/health
```

### Node.js（開発・検証用のみ）

```bash
cp .env.example .env
npm install
npm run build
TGS_ALLOW_HOST_START=1 npm run dev
```

`npm run start`はDocker外では本番常駐として拒否されます。ホスト上での短時間検証だけ`TGS_ALLOW_HOST_START=1 npm run start`を使用します。

## Current system-log routing

Legacy Registryは`project_id=Pxxx`とseverity Topicを使います。

vNextのTenant / Namespace / Routeへ自動変換しません。

## Existing User Storage境界

`TELEGRAM_APP_STORAGE_CHAT_ID`はAstera Appのユーザ向けストレージ専用private Forum Group IDです。System Log用の`TELEGRAM_CHAT_ID` / TGserver ZEROとは用途が異なり、severity topicやingest laneと混在させません。

Current user storageは**1 Telegram forum topic = 1 user**をコードで強制します。Topic名は`sha256(userId)`由来の`U-<先頭16hex>`で、`UserStorageService`が作成しRedisへMappingします。

`storage-registry.json`はsystem log / ingest用であり、user storageのtopic解決には使いません。

## セキュリティと運用

- `.env`をGit Repositoryへ含めません。
- Bot Token、API Key、SSH秘密鍵などの機密情報をCode、Log、KBへ直接記述しません。
- Production deployはMaster Approval Boundaryを守ります。

## vNextとの分離

vNextの作業・Current state・未完・CIは[`README_VNEXT.md`](README_VNEXT.md)と`docs/VNEXT_*.md`を確認します。

ZERO Runtime / ProductionをvNext Sourceの存在だけで変更済みと扱いません。
