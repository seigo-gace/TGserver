# TGserver ZERO — Existing legacy Runtime

## Scope

TGserver ZEROは、Master専用の既存Development / Server Log Groupとcurrent v1.5 Runtimeだけを指します。

このREADMEへTGserver vNextの`/v1/*`、PostgreSQL、Routing Registry、Group Pool、vNext Bot / Group等を記載しません。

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

## Current system-log routing

Legacy Registryは`project_id=Pxxx`とseverity Topicを使います。

vNextのTenant / Namespace / Routeへ自動変換しません。

## User Storage boundary

Current `TELEGRAM_APP_STORAGE_CHAT_ID`はsystem log Groupと分離したexisting user-storage laneです。

current user-storage contractとvNext Native Object contractを同一機能として扱いません。

## vNextとの分離

vNextの作業・Current state・未完・CIは[`README_VNEXT.md`](README_VNEXT.md)と`docs/VNEXT_*.md`を確認します。

ZERO Runtime / ProductionをvNext Sourceの存在だけで変更済みと扱いません。
