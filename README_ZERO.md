# TGserver ZERO — Master専用 Development / Server Log Group

## 概要・位置づけ

**TGserver ZERO** は、Master本人だけが利用する既存Telegram Groupを使ったDevelopment / Server Log基盤です。

既存v1.5 RuntimeはTelegramを永続的なクラウドログストレージとして利用し、VPSは一時的な処理層、Meilisearchは再構築可能な検索Indexとして使います。

このREADMEが扱うのは既存v1.5系だけです。現在別Branchで開発中のTGserver vNextはTGserver ZEROへ含めません。ZEROとvNextの仕様・Runtime・API・Group・READMEを混在させません。

## 設計ステータス

- **バージョン**: v1.5
- **ステータス**: 設計確定済み、Phase 2a実装系
- **親プロジェクト**: LibralCore

## 目的

ChatGPTを使った開発で、ChatGPT自身がServerへSSH操作できない場合でも、GitHubを証拠窓口として次を直接確認できる状態にします。

1. Project側のSource / Test / Build / CI結果はGitHub Actionsから読む。
2. 実Runtime / Server LogはTGserver ZEROへ保存する。
3. ChatGPTはTGserver Repositoryの中央Readerから既存`POST /search`を呼ぶ。
4. Masterが毎回VPS LogをコピーしてCHATへ貼る作業を減らす。

## 主要ドキュメント

TGserver ZEROを理解・利用するときは次を参照します。

1. `README_ZERO.md`
2. `PROJECT_INDEX.md`
3. `docs/STRUCTURE.md`
4. `docs/SPEC_v1.5.md`
5. `docs/DESIGN_DECISIONS.md`
6. `docs/TGSERVER_ZERO_PROJECT_INTEGRATION.md`
7. `AGENT.md`

## 既存v1.5の固定設定と制約

| 項目 | 値 |
|---|---|
| TGS支配制約 | 単一グループあたり20通/分 |
| Telegram message上限 | 4096文字 |
| 1 Group上限 | 10プロジェクト |
| Current Group | `G001` + `G002 (TGserver 1st)` |
| dedup窓 | 24時間 |
| Topic形式 | `P001_error` / `P001_warn` / ... / `P001_trace` |

`1 Group=10 Project`は、10 Project × 5 severity = 50 bufferを上限にする既存設計です。11件目以降をG001へ詰め込まず、別Groupへ静的配置する設計を維持します。

Current Source RegistryではG001は10/10、G002は3/10です。

旧案の`30 ops/sec`支配設計、`50プロジェクト`、`P001_logs_error`はCurrent ZEROでは使用しません。

## TGserver ZEROで再利用する既存機能

既存v1.5 Runtimeの次のAPIをそのまま使用します。

- `GET /health`
- `POST /ingest`
- `POST /ingest/bulk`
- `POST /search`

外部からのReaderは既存Cloudflare Access経由のURLを使用し、TGserver本体は従来どおりlocalhost bindを維持します。

新しい公開Log API、別Database、別Search Engine、別Secret配布経路は作りません。

## 永続保存と検索のAuthority

- Telegram / TGserver ZERO Group: durable raw-log authority
- Meilisearch: rebuildable search index
- Redis: dedup / hot state
- GitHub Artifact: ChatGPTへ渡す一時的な検索結果Evidence

`POST /search`はMeilisearchを検索します。Telegram全履歴を毎回直接走査するAPIではありません。

したがって、Telegramに存在する古いLogがCurrent Meili Indexへ入っていない場合、そのLogは現在の`/search`だけでは取得できません。全Telegram Archiveの再Index / Rebuildは別作業です。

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

## Existing User Storage境界

`TELEGRAM_APP_STORAGE_CHAT_ID`はAstera Appのユーザ向けストレージ専用private Forum Group IDです。System Log用の`TELEGRAM_CHAT_ID` / TGserver ZEROとは用途が異なり、severity topicやingest laneと混在させません。

Current user storageは**1 Telegram forum topic = 1 user**をコードで強制します。Topic名は`sha256(userId)`由来の`U-<先頭16hex>`で、`UserStorageService`が作成しRedisへMappingします。

`storage-registry.json`はsystem log / ingest用であり、user storageのtopic解決には使いません。

## GitHub中央Reader

中央Readerは次です。

- Workflow: `.github/workflows/tgserver-zero-search.yml`
- Repository map: `.github/tgserver-zero-project-map.json`
- Parser / sanitizer: `scripts/tgserver-zero-bridge.js`
- Request template: `.github/ISSUE_TEMPLATE/tgserver-zero-search.md`

### 実行Flow

```text
ChatGPT
  -> seigo-gace/TGserver に [TGZERO] Issue作成
  -> Owner-only GitHub Actions
  -> Cloudflare Access
  -> TGserver ZERO GET /health
  -> TGserver ZERO POST /search
  -> response sanitize
  -> 3日保持Artifact
  -> Issueへrun/artifact情報を記録
  -> Success時Issue close
  -> ChatGPTがActions Log / Artifactを読む
```

検索のためにRepository Source JSONを変更・Commitする方式は使用しません。

## Current Repository -> TGserver ZERO Project mapping

| Repository / Project | stream | project_id | Group | Source Registry state |
|---|---|---:|---|---|
| `seigo-gace/TGserver` | `default` | `P001` | G001 | registered |
| `seigo-gace/astera_v8` | `default` | `P002` | G001 | registered |
| `seigo-gace/debug-ai` | `runtime` | `P004` | G001 | registered |
| `seigo-gace/debug-ai` | `kb` | `P005` | G001 | registered |
| `seigo-gace/Deterministic-Japanese-Parser-MCP` | `default` | `P006` | G001 | registered |
| `seigo-gace/asteria` | `default` | `P007` | G001 | registered (AsteriaAI) |
| `G-ACE-inc/server-core` | `default` | `P008` | G001 | registered |
| `ai-core` | — | `P009` | G001 | Source Registry registered; GitHub Repository authority not found, Reader map pending |
| `seigo-gace/astera-app` | `default` | `P010` | G001 | registered |
| `seigo-gace/Libral-Vault` | `default` | `P011` | G002 | registered |
| `seigo-gace/modular-catalog` | `default` | `P012` | G002 | registered |
| `seigo-gace/webhook-gateway` | `default` | `P013` | G002 | registered |

この表はSource Registryの登録状態です。各ProjectのCurrent Producer / Topic / Runtime接続が実動している証明とは別です。実利用時はProject側Evidenceで確認します。

`P003`はCurrent mapへ自動登録しません。Development / Server共通利用として必要かを別途明示決定するまでTGserver ZERO中央Readerの通常Project mapから除外します。

G001は`P001-P010`で10/10です。Masterが新設したTelegram Group **TGserver 1st** をG002としてSource Registryへ登録し、`P011-P013`を静的配置しています。G002は3/10です。

上表に無いRepositoryを推測で既存`Pxxx`へ割り当てません。新しいProjectはTGserver ZERO側で正式にProject ID / Topic / Producer contractを登録してからmapへ追加します。

## Search Issue Contract

Issue titleは`[TGZERO]`で開始します。Issue bodyはJSONだけを置きます。

```json
{
  "kind": "tgserver-zero-search",
  "repo": "seigo-gace/debug-ai",
  "stream": "runtime",
  "query": "",
  "severity": "error",
  "from": null,
  "to": null,
  "purpose": "current runtime error verification"
}
```

### Rules

- `repo`はRepository mapの完全一致だけを許可します。
- 1 Repositoryに複数streamがある場合は`stream`必須です。
- `severity`は`error / warn / info / debug / trace`だけです。
- 任意Command、Shell、URL、Secret、Project ID直接指定はIssue入力から受けません。
- Cloudflare service tokenはTGserver Repository Secretだけに保持し、各Projectへ複製しません。
- Search resultはArtifact化前にSecret / Token形状をsanitizerで除去します。
- 成功Artifact保持は3日です。

## ChatGPT開発時の使い分け

### Source / Test / Build

対象Project自身のGitHub Actionsを使用します。

### Runtime Logが必要

TGserver ZERO中央Readerを使用します。

### Server Mutationが必要

TGserver ZERO Readerでは実行しません。Deploy / restart / recreate / Secret / Provider変更はserver-core Approval Boundaryに従う別操作です。

## Known Boundary

Current legacy `/search`はMeilisearchのCurrent search responseを返します。広い条件の検索では返却件数より`estimatedTotalHits`が多い場合があります。

TGserver ZERO中央Readerの目的は、開発・Server検証で必要なTargeted Logを安全に取得することです。Telegram全Archiveの完全dump機能やvNext Searchへ置き換えることは今回の範囲外です。

Source RegistryへG002を追加したことは、G002のseverity Topic provision、Producer接続、Runtime Deploy、実Log送信成功までを意味しません。それらはRuntime Evidenceで別検証します。

## Project導入

各ProjectでのGitHub Test/Verify連携とTGserver ZERO実利用手順は次を正とします。

- `docs/TGSERVER_ZERO_PROJECT_INTEGRATION.md`
- `docs/templates/dev-probe.yml`

## セキュリティと運用

- `.env`をGit Repositoryへ含めません。
- Bot Token、API Key、SSH秘密鍵などの機密情報をCode、Log、KBへ直接記述しません。
- Production deployはMaster Approval Boundaryを守ります。
- GitHub ReaderへServer任意Command実行能力を入れません。

## vNextとの境界

TGserver vNextは新規開発Lineです。

- ZEROの`P001-P013`、legacy `/search`、既存Cloudflare routeをvNext契約へ読み替えない。
- vNextの`/v1/*`、PostgreSQL、Routing Registry、Group Pool等をZERO中央Readerで使用しない。
- ZERO改修のためにvNext Runtime / Group / Bot / Routeを変更しない。
