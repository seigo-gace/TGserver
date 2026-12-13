# TGserver ZERO — Master専用 Development / Server Log Group

## 概要・位置づけ

**TGserver ZERO** は、Master本人だけが利用する既存Telegram Groupを使ったDevelopment / Server Log基盤です。

既存v1.5 RuntimeはTelegramを永続的なクラウドログストレージとして利用し、VPSは一時的な処理層、Meilisearchは再構築可能な検索Indexとして使います。

このREADMEが扱うのは既存v1.5系だけです。現在別Branchで開発中のTGserver vNextはTGserver ZEROへ含めません。ZEROとvNextの仕様・Runtime・API・Group・READMEを混在させません。

## 設計ステータス

- **バージョン**: v1.5
- **ステータス**: ZERO GitHub中央ReaderとP014 KB Logは実E2E済み。Canonical Development Eventは2026-10-29 JSTにP015のVPS発Gateway→Telegram flush→検索相関まで確認済み。system収集も再開。全履歴catch-upとPC発Producerは未完了
- **親プロジェクト**: LibralCore

## 目的

ChatGPTを使った開発で、ChatGPT自身がServerへSSH操作できない場合でも、GitHubを証拠窓口として次を直接確認できる状態にします。

1. Project側のSource / Test / Build / CI結果はGitHub Actionsから読む。
2. 実Runtime / Server LogはTGserver ZEROへ保存する。
3. ChatGPTはTGserver Repositoryの中央Readerから既存`POST /search`を呼ぶ。
4. Masterが毎回VPS LogをコピーしてCHATへ貼る作業を減らす。
5. 長時間開発では検索Coverage、Event time / Ingest time、Producer / Index状態、内部Failure、Telegram raw correlationをEvidenceとして分離する。

## 主要ドキュメント

TGserver ZEROを理解・利用するときは次を参照します。

1. `README_ZERO.md`
2. `PROJECT_INDEX.md`
3. `docs/STRUCTURE.md`
4. `docs/SPEC_v1.5.md`
5. `docs/DESIGN_DECISIONS.md`
6. `docs/DESIGN_DELTA.md`
7. `docs/TGSERVER_ZERO_PROJECT_INTEGRATION.md`
8. `docs/TGSERVER_ZERO_AUDIT_EVIDENCE.md`
9. `docs/TGSERVER_ZERO_OPERATIONS.md`（Topic台帳の保護・安全な反映・分かりやすい表示名）
10. `AGENT.md`

## 既存v1.5の固定設定と制約

| 項目 | 値 |
|---|---|
| TGS支配制約 | 単一グループあたり20通/分 |
| Telegram message上限 | 4096文字 |
| 1 Group上限 | 10プロジェクト |
| dedup窓 | 24時間 |
| Topic形式 | `P001_error` / `P001_warn` / ... / `P001_trace` |

G001は`P001-P010`で10/10、G002は`P011-P015`で5/10です。2026-10-29 JSTにLive台帳75/75とP015既存canaryの検索/message相関を再照合しました。PC発Producerや全履歴coverageは別途検証です。登録管理の入口はserver-core `python3 /home/admin1/server-core/scripts/tgzero_admin.py lookup --repo OWNER/REPO`。追加は `register --request /private/request.json` でTopic作成から既存Compose反映・実プロセス読込SHA照合まで進め、`runtime-status` で確認します。実装と正本5ファイルは本Repositoryが所有し、server-coreの発見契約へID台帳を複製しません。手順の正本は [`docs/TGSERVER_ZERO_OPERATIONS.md`](docs/TGSERVER_ZERO_OPERATIONS.md)。11件目をG001へ追加しません。

## TGserver ZEROで再利用する既存機能

既存v1.5 Runtimeの次のAPIをそのまま使用します。

- `GET /health`
- `POST /ingest`
- `POST /ingest/bulk`
- `POST /search`

外部からのReaderは既存Cloudflare Access経由のURLを使用し、TGserver本体は従来どおりlocalhost bindを維持します。

新しい公開Log API、別Database、別Search Engine、別Secret配布経路は作りません。

### Canonical Development Event v1 internal ingress

Wave 1では、既存Runtime Log経路とは別に`POST /internal/development/events`を追加する。これは**新しい公開Log APIではなく、既存TGserver ZEROへCanonical Development Eventを接続する内部Adapter入口**である。

- Schemaは`gace.development.event.v1`固定。
- `event_id`は`schema / source_surface / project.repository / project.stream / session_id / sequence`の6行Canonical Stringから生成したlowercase SHA-256 hexを検証する。
- Producerは`project_id`を指定せず、`project.repository + project.stream`を渡す。TGserverが`.github/tgserver-zero-project-map.json`で中央解決する。
- Mapping先`project_id`は`storage-registry.json`にも存在することを確認し、不一致はfail-closed。
- `summary`は既存BatcherのJSON `text`抽出でTelegramへ表示し、Canonical Event全体は検索用`message`内に保持する。
- `occurred_at`は既存`event_timestamp`へ接続し、`ingested_at`はTGserverが付与する。
- `event_id`はRedis hot stateで第一Idempotency Keyとして扱い、同一IDのPayload差分はConflict拒否する。
- Canonical laneだけはTelegram raw保存完了を待ってから`event_id=done`へ確定する。配送失敗時はclaimを解放してRetry可能にする。
- legacy `POST /ingest` / `POST /ingest/bulk`は従来どおりnon-blocking deliveryを維持する。
- Gateway Source integrationは既存Product-neutral `POST /internal/events`を使用し、登録Destination `tgserver-development-events`が`data`をCanonical ingressへJSON配送する。
- `collector/devlog_producer.py`は既存SQLite durable outbox/redactionを再利用し、`eventId=event_id`、`eventType=gace.development.event.v1`、Consumer設定`sourceId`、固定DestinationでGeneric Internal Event APIへ送る。
- ProducerはTGserver direct fallbackを持たず、Gatewayの202 durable receipt後だけoutboxをacceptedへ進める。
- Runtime Deploy / Secret injection / live E2Eは別状態として扱う。

Source/CIとProduction Runtimeは別状態として扱い、Runtime E2E完了前にLive PASSとはしない。

## 永続保存と検索のAuthority

- Telegram / TGserver ZERO Group: durable raw-log authority
- Meilisearch: rebuildable search index
- Redis: dedup / hot state
- GitHub Artifact: ChatGPTへ渡す一時的な検索結果Evidence

`POST /search`はMeilisearchを検索します。Telegram全履歴を毎回直接走査するAPIではありません。

したがって、Telegramに存在するLogがCurrent Meili Indexへ入っていない場合、そのLogは現在の`/search`だけでは取得できません。**検索0件は、それだけで「事象なし」の証明にはなりません。**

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

## GitHub中央Reader

中央Readerは次です。

- Workflow: `.github/workflows/tgserver-zero-search.yml`
- Repository map: `.github/tgserver-zero-project-map.json`
- Request parser / sanitizer: `scripts/tgserver-zero-bridge.js`
- Bounded multi-page collector: `scripts/tgserver-zero-collect.js`
- Request template: `.github/ISSUE_TEMPLATE/tgserver-zero-search.md`

### 実行Flow

```text
ChatGPT
  -> seigo-gace/TGserver に [TGZERO] Issue作成
  -> Owner-only GitHub Actions
  -> Cloudflare Access
  -> TGserver ZERO GET /health
  -> TGserver ZERO POST /search をbounded multi-page取得
  -> response sanitize
  -> Coverage / Producer / Index / Correlation Evidence付与
  -> 3日保持Artifact
  -> COMPLETE=true の時だけIssue close
  -> ChatGPTがActions Log / Artifactを読む
```

検索のためにRepository Source JSONを変更・Commitする方式は使用しません。

## Audit Evidence

詳細Contractは`docs/TGSERVER_ZERO_AUDIT_EVIDENCE.md`を正とします。

固定Bound:

- 100 records/page
- max 20 pages
- max 2000 records
- max Artifact 12 MiB
- 20 seconds/request
- 5 minutes/workflow

Artifactは`RETURNED_COUNT / ESTIMATED_TOTAL / COMPLETE / SEARCH_COMPLETENESS / NEXT_CURSOR / REMAINING_STATE`を明示します。途中取得をFULL_COMPLETEとして扱いません。

新しいLogでは`event_timestamp`とTGserverが付与する`ingested_at`を分離し、legacy`timestamp`はEvent time aliasとして維持します。

`mode=audit_failures`では外側severityだけに依存せず、内部`FAIL / ERROR / UNKNOWN / BLOCKED / non-zero exit_code`を探索します。

Index全件Coverageを証明するdurable ledger / complete reindex verificationはCurrent ZEROにはまだ無いため、Current Queryを最後まで読めても`INDEX_COVERAGE_STATE=FULL_INDEX_COVERAGE_NOT_PROVEN`を維持します。0件を安易なNegative Evidenceに昇格しません。

## Current Repository -> TGserver ZERO Project mapping

| Repository / Project | stream | project_id | Group | Source Registry state |
|---|---|---:|---|---|
| `seigo-gace/TGserver` | `default` | `P001` | G001 | registered |
| `seigo-gace/astera_v8` | `default` | `P002` | G001 | registered |
| `astera-v8-personal` | - | `P003` | G001 | registered / normal Reader map除外 |
| `seigo-gace/debug-ai` | `runtime` | `P004` | G001 | registered |
| `seigo-gace/debug-ai` | `kb` | `P005` | G001 | registered |
| `seigo-gace/Deterministic-Japanese-Parser-MCP` | `default` | `P006` | G001 | registered |
| `seigo-gace/asteria` | `default` | `P007` | G001 | registered |
| `G-ACE-inc/server-core` | `default` | `P008` | G001 | registered |
| `ai-core` | - | `P009` | G001 | Source Registry only / GitHub Repo authority pending |
| `seigo-gace/astera-app` | `default` | `P010` | G001 | registered |
| `seigo-gace/Libral-Vault` | `default` | `P011` | G002 | registered |
| `seigo-gace/modular-catalog` | `default` | `P012` | G002 | registered |
| `seigo-gace/webhook-gateway` | `default` | `P013` | G002 | registered |
| `seigo-gace/gace-dev-kb` | `default` | `P014` | G002 | registered |

この表はSource Registryの登録状態です。Producer / Topic / Runtime接続が実動している証明とは別です。

## Search Issue Contract

Issue titleは`[TGZERO]`で開始します。Issue bodyはJSONだけを置きます。

```json
{
  "kind": "tgserver-zero-search",
  "repo": "seigo-gace/debug-ai",
  "stream": "runtime",
  "query": "",
  "severity": null,
  "from": null,
  "to": null,
  "mode": "search",
  "cursor": null,
  "purpose": "current runtime verification"
}
```

### Rules

- `repo`はRepository mapの完全一致だけを許可します。
- 1 Repositoryに複数streamがある場合は`stream`必須です。
- `severity`は`error / warn / info / debug / trace`だけです。
- `mode`は`search / audit_failures`だけです。
- `cursor`はReader発行の`v1:<offset>`だけを受けます。
- 任意Command、Shell、URL、Secret、Project ID直接指定、任意Meili optionはIssue入力から受けません。
- Cloudflare service tokenはTGserver Repository Secretだけに保持し、各Projectへ複製しません。
- query / purposeに明確なSecret形状が含まれる場合はfail-closed rejectします。
- Search resultはArtifact化前にSecret / Token形状をsanitizerで除去します。

## Topic audit / provision

GitHubへCommitされている`.tgs-state/topics.json`はLive Runtime stateの証明ではありません。Topic作成前はVPS上のLive `.tgs-state/topics.json`をReadbackします。

```bash
npm run topics:provision -- --audit --registry <LIVE_REGISTRY_JSON> --state <LIVE_TOPICS_JSON>
```

Provisionは真に新規の承認対象だけに実行します。既存P015は作成済みなので再作成しません。Live state・バックアップ・Provider履歴を照合する正本手順は運用文書を参照します。

```bash
npm run topics:provision -- --project <APPROVED_NEW_PROJECT> --confirm-live-state --baseline-sha256 <AUDITED_LIVE_STATE_SHA256> --registry <LIVE_REGISTRY_JSON> --state <LIVE_TOPICS_JSON>
```

`--registry` / `--state`でAuthority pathを明示できます。Live state不明のままProvisionしません。

Provider mutation前に、対象となる全GroupがForumであり、BotがTopic管理権限を持つことをpreflightします。1 Groupでも条件を満たさなければ、最初のTopicを作る前にfail-closedします。

作成成功したTopicは1件ごとにLive stateへ即時保存します。通信断やProcess interruptionが起きても、作成済みTopic IDを失って次回重複作成しにくい状態を維持します。

過去のSource検証はHEAD `03d43cb44536194ce237709300517ba39bf86799` / TGS CI #307。最新Source/CI/RuntimeはCurrent #50を参照します。Source/CI PASSはProvider Runtime作成完了を意味しません。

画像・Telegram UIだけでTopic IDをSourceへ推測転記せず、作成後はProducer実送信と中央Reader検索でRuntime Evidenceを確認します。

## ChatGPT開発時の使い分け

### Source / Test / Build
対象Project自身のGitHub Actionsを使用します。

### Runtime Log
TGserver ZERO中央Readerを使用します。

### Server Mutation
TGserver ZERO Readerからは実行しません。Deploy / restart / recreate / Secret / Provider変更はserver-core Approval Boundaryに従う別操作です。

## Existing User Storage境界

`TELEGRAM_APP_STORAGE_CHAT_ID`はAstera Appのユーザ向けストレージ専用private Forum Group IDです。System Log用のTGserver ZEROとは用途が異なり、severity topicやingest laneと混在させません。

## セキュリティと運用

- `.env`をGit Repositoryへ含めません。
- Bot Token、API Key、SSH秘密鍵などの機密情報をCode、Log、KBへ直接記述しません。
- Production deployはMaster Approval Boundaryを守ります。
- GitHub ReaderへServer任意Command実行能力を入れません。

## vNextとの境界

TGserver vNextは新規開発Lineです。

- ZEROのlegacy `/search`、既存Cloudflare routeをvNext契約へ読み替えない。
- vNextの`/v1/*`、PostgreSQL、Routing Registry、Group Pool等をZERO中央Readerで使用しない。
- ZERO改修のためにvNext Runtime / Group / Bot / Routeを変更しない。

## Search correlation (candidate 2026-12-11)
The existing Reader accepts optional validated exact `event_id` (64 lowercase hex), `hash` (16 lowercase hex), and `request_id` (req_ plus 24 lowercase hex) fields, scoped by the existing repo/stream mapping. Keep the old `query` keyword route for historical documents that lack structured identity. Do not infer an event was produced from a Host request ID alone. Canonical Telegram posts retain compact identity/time markers; new raw-confirmed batches use the private pending-index recovery in the existing state volume. Meili task enqueue is not success. Pending batch count is global and is not historical coverage. Source candidate only until authorized activation and real readback.

Existing callers using a bare req_ ID or 64-hex SHA-256 in query automatically use identity lookup. If the exact structured query is empty, the Reader checks legacy keyword candidates, then a bounded project-scoped scan if necessary, and validates the returned identity/project. When the index has no match or is temporarily unavailable, raw-confirmed pending documents may be returned for exact scoped lookups, explicitly marked as pending and incomplete. The optional Canonical request_id field is preserved from the authorized producer; it must be an observed Host request, not an invented one.

2026-12-11 candidate: all log formats receive compact searchable Telegram markers; actual message IDs remain in the index after delivery. Exact `sha256` matches 64-hex digest values; `event_id` is strict Canonical identity and `hash` is the existing 16-hex log hash. General keyword results require every requested term; the Meili pagination cap is explicitly partial, not an absence or full retrieval. Additive metadata migration uses the existing maintenance interval, 200 records per batch, no Telegram repost or full index replacement; numeric time filters become available only after missing-version search is exhausted. Runtime coverage beyond indexed records remains unproven. PR159 real-corpus CI uses five fixed private sanitized artifacts only on its own candidate branch while they are retained; production does not depend on these fixtures.
