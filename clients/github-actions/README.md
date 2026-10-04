# TGserver GitHub Evidence Reader

このFolderは、各Project RepositoryのGitHub ActionsからTGserverの既存Log/EvidenceをREAD ONLYで検索するための配布Templateです。

## Purpose

ChatGPT/Codex/CIが長時間処理の完了待ちを同一Turnでpollし続けず、TGserverをLog Authorityのまま維持し、必要時だけGitHub Actionsが`/health`と`/search`を短時間Readbackします。

## Install per repository

1. `tgserver-evidence-read.yml`を対象Repositoryの`.github/workflows/tgserver-evidence-read.yml`へ配置する。
2. `tgserver-evidence-queries.example.json`を基に`.github/tgserver-evidence-queries.json`を作り、対象Project IDと検索Queryだけ定義する。
3. GitHub Repository variable `TGSERVER_BASE_URL`へCurrent TGserver Public HTTPS Base URLを登録する。
4. Public RouteがCloudflare Access配下なら`TGSERVER_CF_ACCESS_CLIENT_ID` / `TGSERVER_CF_ACCESS_CLIENT_SECRET`をGitHub Actions Secretへ登録する。
5. TGserver Bearer認証が必要なら`TGSERVER_API_TOKEN`をGitHub Actions Secretへ登録する。

Secret値をGitへ保存しない。

## Safety boundary

Workflowが呼ぶTGserver Endpointは次の2つだけです。

- `GET /health`
- `POST /search`

`/ingest`、`/ingest/bulk`、Control/Admin/Storage mutation Endpointは呼びません。

Search resultはGitHub Artifactへ保存する前にcredential-like keyとBearer/token-like文字列を再redactします。1 Queryのlimitは1〜100、1回のWorkflowで最大20 Queryです。Artifact retentionは3日です。

## Project allocation

Project ID / Topic allocationはTGserver `storage-registry.json`がAuthorityです。IDを推測して使用せず、Current Registryを確認します。

Current G001 source allocation on this branch:

- P004 `debug-ai-runtime`
- P005 `debug-ai-kb`
- P006 `deterministic-japanese-parser-mcp`
- P007 `gace-development`
- P008 `gace-server`

P007/P008はSource Registry allocationです。実Telegram Topic provisionとLive Runtime反映は別状態として検証します。

## Reuse note

TGserver RepositoryはPrivateなので、Public RepositoryからPrivate TGserver Repositoryのreusable workflowを直接参照する方式には依存しません。Public/Privateの両方で同じ挙動にするため、このportable workflowを各Repositoryへ配置する方式を標準とします。
