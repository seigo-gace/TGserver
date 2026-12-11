# TGserver ZERO — Project Integration / 実利用指示書

## この文書の目的

各ProjectのAI / Developerが、TGserver ZEROを別方式へ作り替えず、GitHub経由でDevelopment EvidenceとRuntime LogをChatGPTから直接取得し、長時間開発の失敗・Retry・手戻りまで監査できるようにするための実利用指示書です。

TGserver ZEROのSource Registry / Reader Map / Project導入境界は本書を正とし、監査Evidenceの詳細は`docs/TGSERVER_ZERO_AUDIT_EVIDENCE.md`を正とします。

## 絶対境界

1. 対象は**TGserver ZERO**。TGserver vNextを使わない。
2. Cloudflare Access Service Tokenを各Projectへ複製しない。
3. 各ProjectからTGserver APIを直接叩く別Readerを新設しない。
4. Runtime Log検索は`seigo-gace/TGserver`中央Readerだけを使う。
5. Project側は自分のSource / Test / Build / VerifyをGitHub Actionsで実行する。
6. Issue本文から任意Shell / URL / Secret / project_id / Meili optionを受けない。
7. restart / deploy / recreate / Secret / Provider変更をDevelopment ProbeやZERO Readerから実行しない。
8. Project ID、Topic ID、Runtime値を推測しない。
9. Source Registry登録、Topic provision、Producer接続、Index検索成功、Telegram raw保存を別状態として扱う。
10. `PARTIAL`、`UNKNOWN`、0件検索を成功・不存在証明へ読み替えない。

## 標準Flow

```text
ChatGPT
  |
  +-- Source / Test / Build
  |     -> 対象Repositoryの owner-only [DEV-PROBE]
  |     -> Project canonical verify
  |     -> Actions Job Log / Artifact
  |
  +-- Runtime / Server Log
        -> seigo-gace/TGserver の owner-only [TGZERO]
        -> Cloudflare Access
        -> legacy GET /health + POST /search
        -> bounded multi-page collector
        -> sanitize + Coverage/Producer/Index/Correlation Evidence
        -> Artifact
        -> ChatGPT readback
```

MasterがTerminalからLogをCHATへ貼る操作は、この経路で取得できないRuntime Evidenceだけに限定します。

---

# 1. Current TGserver ZERO Registry

## Group配置

| Group | Role | Source project count | Capacity |
|---|---|---:|---:|
| `G001` | 初代TGserver ZERO | 10 | 10/10 |
| `G002` | `TGserver 1st` | 5 | 5/10 (P015 Live台帳5/5を2026-10-29 JST再照合) |

1 Groupの正規上限は10 Projectです。10 Project × 5 severity = 50 bufferの既存設計を維持し、11件目以降をG001へ詰め込みません。

## Project登録

| Repository / Project | stream | project_id | Group | Source state |
|---|---|---:|---|---|
| `seigo-gace/TGserver` | `default` | `P001` | G001 | registered |
| `seigo-gace/astera_v8` | `default` | `P002` | G001 | registered |
| `astera-v8-personal` | - | `P003` | G001 | registered / normal Reader map除外 |
| `seigo-gace/debug-ai` | `runtime` | `P004` | G001 | registered |
| `seigo-gace/debug-ai` | `kb` | `P005` | G001 | registered |
| `seigo-gace/Deterministic-Japanese-Parser-MCP` | `default` | `P006` | G001 | registered |
| `seigo-gace/asteria` | `default` | `P007` | G001 | registered |
| `G-ACE-inc/server-core` | `default` | `P008` | G001 | registered |
| `ai-core` | - | `P009` | G001 | Source Registry only / GitHub Repository authority pending |
| `seigo-gace/astera-app` | `default` | `P010` | G001 | registered |
| `seigo-gace/Libral-Vault` | `default` | `P011` | G002 | registered |
| `seigo-gace/modular-catalog` | `default` | `P012` | G002 | registered |
| `seigo-gace/webhook-gateway` | `default` | `P013` | G002 | registered |
| `seigo-gace/gace-dev-kb` | `default` | `P014` | G002 | registered |
| `seigo-gace/G-ACEserver` | `default` | `P015` | G002 | Live台帳5/5・既存VPS canary相関確認。PC発Producerは未検証 |

`ai-core=P009`はRepository authorityが確認できるまで架空Repo名をReader Mapへ追加しません。

Source Registryへ存在しないProjectへ既存P番号を流用しません。

---

# 2. 各ProjectへDevelopment Probeを導入する手順

Template: `docs/templates/dev-probe.yml`

対象ProjectのAIは、Current大原則 → server-core必要Authority → 対象Project Authorityを読み、Projectに既存するCanonical Test / Verify / Buildを再利用します。

必須Rule:

1. 新しいTest Frameworkを勝手に作らない。
2. `.github/workflows/dev-probe.yml`はowner-onlyにする。
3. Issue本文は実行要求だけにし、任意Commandを受けない。
4. 実行CommandはRepository Source側へ固定する。
5. 既存Test reportがある場合だけArtifactへ追加する。
6. GitHub Actionsの実Job Log / ArtifactをChatGPTがReadbackしてPASS判定する。

---

# 3. ChatGPTがTGserver ZERO Logを取得する方法

対象ProjectへCloudflare Secretを追加しません。`seigo-gace/TGserver`へ`[TGZERO]` Issueを作成します。

通常検索例:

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
  "purpose": "runtime evidence verification"
}
```

内部Failure監査では`mode=audit_failures`を使います。外側severityを指定せず、新Schemaの`audit_failure`とlegacy全文Keyword scanを併用します。

### 中央Readerが返す最低Evidence

```text
RETURNED_COUNT
ESTIMATED_TOTAL
COMPLETE
SEARCH_COMPLETENESS
NEXT_CURSOR
REMAINING_ESTIMATE
REMAINING_STATE
INDEX_HEALTH
INDEX_SEARCH_VERIFIED
INDEX_COVERAGE_STATE
PRODUCER_VERIFIED
PRODUCER_VERIFICATION_BASIS
LAST_INGEST_AT
NEGATIVE_EVIDENCE_STATE
TELEGRAM_RAW_CORRELATION
```

固定Boundは100件/Page、最大20 Page、最大2000件、Artifact 12 MiB、HTTP 20秒/request、Workflow 5分です。

`COMPLETE=false`ならIssueを自動Closeしません。Partial ArtifactをFull completeとして扱いません。

### Event time / Ingest time

新しいDocumentでは:

- `event_timestamp`: 実Event発生時刻
- `timestamp`: event timeのlegacy互換alias
- `ingested_at`: TGserverが付与する受理時刻

過去Runを後送した場合でもEvent timeとIngest timeを区別します。

### Negative Evidence

検索0件だけで「事象なし」と断定しません。

Current ZEROではlegacy recoverable indexingの全件Coverageを証明するledgerが無いため、通常は`INDEX_COVERAGE_STATE=FULL_INDEX_COVERAGE_NOT_PROVEN`です。Producerが確認でき、IndexがHealthyで、Query paginationがCompleteでも、Coverage未証明なら`NEGATIVE_EVIDENCE_STATE=INCONCLUSIVE_INDEX_COVERAGE_UNPROVEN`を維持します。

---

# 4. Topic Audit / Provision

Telegram UIの見た目とGitHub commit済み`.tgs-state/topics.json`だけをLive Topic Authorityとして扱いません。TGserver Runtime RouterはVPS上のLive `.tgs-state/topics.json`を使用するため、Topic作成前にそのLive stateをReadbackします。

### Read-only audit

新規登録は先に `npm run topics:onboarding-audit -- --repo <OWNER/REPO> --stream <STREAM> --registry <LIVE_REGISTRY> --state <LIVE_STATE>`。Reader mapと台帳を分けて確認する。実行例・上限・新設/復旧・Runtime対応表reloadの正本は [`TGSERVER_ZERO_OPERATIONS.md`](TGSERVER_ZERO_OPERATIONS.md)。Source snapshotをLiveとして扱わない。

```bash
npm run topics:provision -- --audit
```

Registryの各Project × 5 severityとLive stateを比較し、`PRESENT / MISSING`を出します。

### Provision

Provisionは**既存Live台帳と実Telegram Topicの差分を検証し、台帳バックアップが存在する場合に限って**実施します。新しい運用ルールでは一括 `--group` 指定は禁止です。必須引数は `--project`、`--confirm-live-state`、監査済みLive Stateの `--baseline-sha256` です。

```bash
# 読取監査：実VPSのLIVEパスと既存Backupを指定（この例の変数は実測で設定）
node scripts/topic-ledger-audit.js --registry "$LIVE_REGISTRY" --state "$LIVE_TOPICS" --backup "$LIVE_BACKUP"
# 既存Topicの物理IDが全件復元・照合され、Providerで真に新規が必要なProjectだけ実行可能
npm run topics:provision -- --project "$APPROVED_PROJECT" --registry "$LIVE_REGISTRY" --state "$LIVE_TOPICS" --confirm-live-state --baseline-sha256 "$AUDITED_SHA256"
```

`UNVERIFIED_MISSING`・`BACKUP_CONFLICT`・旧State欠落を新規Topic作成の理由としません。Telegram Groupで過去作成済みのTopicが見える場合は既存Topic IDの復元を優先します。実本番でのTopic新設・改名・Registry更新・Restartは別の保護変更として扱います。標準ルールは [ZERO Operations](TGSERVER_ZERO_OPERATIONS.md) を参照します。

`--registry <path>` / `--state <path>`で明示Authorityを指定できます。

**Live state不明のままProvisionしない。** 既存TopicがTelegramにあるのにstateだけ古い場合、重複Topicを作る危険があるためです。

Bot APIを使った現在のZERO経路にはForum Topic全件を履歴から安全に列挙するRead APIがないため、重複防止はLive Runtime routing stateを基準にします。作成後はProducer実送信と中央Reader検索まで確認します。

---

# 5. Project別利用

- `TGserver`: P001 / default
- `Astera v8`: P002 / default
- `debug-ai`: P004 runtime、P005 kb。stream省略禁止
- `Deterministic Japanese Parser MCP`: P006 / default
- `AsteriaAI`: P007 / default。Astera v8へ相乗りしない
- `server-core`: P008 / default。Rule AuthorityとTGserver実行主体を混同しない
- `ai-core`: P009 Source Registryのみ。Repository authority確認までReader map pending
- `Astera App`: P010 / default
- `Libral Vault`: P011 / default / G002
- `modular-catalog`: P012 / default / G002
- `webhook-gateway`: P013 / default / G002
- `G-ACE KB`: P014 / default / G002
- `Gserver`: P015 / default / G002, source registered only until real topic/live ingest evidence

Projectごとに`REGISTERED / TOPIC_PROVISIONED / PRODUCER_VERIFIED / LAST_INGEST_AT / INDEX_SEARCH_VERIFIED`を分離して確認します。

---

# 6. 各Project Chatへ渡す実利用指示

```text
このProjectへTGserver ZERO / GitHub Development Evidence連携を導入する。

最初にCurrent「Notion活用の大原則」Execution Kernel / Task Routerを適用し、server-core必要Authorityと対象Project Authorityを確認する。

TGserver ZERO Authority:
- seigo-gace/TGserver
- README_ZERO.md
- docs/TGSERVER_ZERO_PROJECT_INTEGRATION.md
- docs/TGSERVER_ZERO_AUDIT_EVIDENCE.md
- docs/templates/dev-probe.yml

目的:
Source/Test/Build/CIは対象RepoのGitHub Actionsから、Runtime LogはTGserver ZERO中央ReaderからChatGPT自身がEvidenceを取得できる状態にする。

Rule:
1. 対象Projectの既存Canonical Verifyを再利用する。
2. owner-only Development Probeを導入する。
3. Issueから任意Shell Commandを受けない。
4. Cloudflare Secretを対象Repoへ複製しない。
5. Runtime Log検索はTGserver ZERO中央Readerだけを使う。
6. Registry登録とTopic/Producer/Index/Raw保存を別状態で検証する。
7. 0件、Partial、UNKNOWNを不存在やPASSにしない。
8. main merge / Production deploy / Provider / Secret / Runtime変更はApproval Boundaryを守る。
9. README/必要Documentを同期する。
10. 実Actions / ArtifactまでReadbackし、未実行をPASSにしない。
```

---

# 7. Read-only Server Probe境界

ZERO Readerへ任意Server Command実行能力を混ぜません。将来のRead-only Probeは固定Operation IDだけを許可し、実Server Executor / Credential / Deployは別Authorityで扱います。

---

# 8. Project導入完成判定

```text
PROJECT_AUTHORITY_READ=PASS
CANONICAL_VERIFY_REUSED=PASS
DEV_PROBE_SOURCE=IMPLEMENTED
DEV_PROBE_CI=PASS
CHAT_ACTIONS_LOG_READBACK=PASS
TGZERO_PROJECT_REGISTERED=PASS or NOT_REQUIRED_FOR_SOURCE_ONLY
TGZERO_GROUP_ASSIGNED=PASS when runtime log is required
TGZERO_TOPIC_PROVISION=VERIFIED when runtime log is required
TGZERO_PRODUCER=VERIFIED when runtime log is required
TGZERO_SEARCH=PASS when runtime log is required
SEARCH_COMPLETENESS_VISIBLE=PASS
PARTIAL_RESULT_CANNOT_BE_FULL_PASS=PASS
SECRET_DUPLICATION=NONE
ARBITRARY_SERVER_COMMAND=NONE
PROJECT_DOCS=UPDATED
```

未確認項目は`NOT_VERIFIED`を維持します。


---

# 9. GPT CHAT Canonical Development Log Relay

GPTアプリのCHAT側で発生する開発上の可視Checkpointは、TGserver Issue Commentを入口として既存Canonical Development Event laneへ送る。

```text
GPT CHAT
  -> owner-only [DEVLOG] Issue Comment
  -> .github/workflows/tgserver-zero-devlog-relay.yml
  -> scripts/tgserver-zero-devlog-relay.js
  -> gace.development.event.v1
  -> collector/devlog_producer.py
  -> Webhook Gateway POST /internal/events
  -> destination tgserver-development-events
  -> TGserver /internal/development/events
  -> Telegram raw + Meilisearch
  -> TGserver ZERO Reader
```

## CHAT側で保存するもの

- Masterの開発指示: `MASTER_INSTRUCTION`
- CHATが確認した事実: `FOUND`
- Blocker / Failure: `BLOCKER` / `FAILED`
- 方針変更: `REPLAN`
- Source / Runtime変更: `MUTATION`
- Test / CI結果: `TEST_RESULT` / `CI_RESULT`
- Commit / Push / PR更新
- Approval boundary
- Deploy / Runtime verification
- Handoff / Session checkpoint

`summary`にはユーザーとアシスタントが実際に見られる開発上必要な内容だけを入れる。Private chain-of-thought、内部reasoning、生のtool dump、Secret、Cookie、Credentialは送らない。

## Issue Comment contract

先頭を必ず `[DEVLOG]` にし、その後をJSON objectにする。

```json
{
  "kind": "gace-chat-devlog",
  "occurred_at": "2026-10-08T01:00:00Z",
  "session_id": "chat-gace-20261008",
  "sequence": 1,
  "repo": "G-ACE-inc/server-core",
  "stream": "default",
  "event_type": "MUTATION",
  "severity": "info",
  "summary": "observable development checkpoint",
  "outcome": "PASS",
  "evidence": ["https://github.com/G-ACE-inc/server-core/issues/10"],
  "privacy": {
    "redacted": true,
    "contains_internal_reasoning": false
  }
}
```

RelayがCanonical `event_id`を6項目Profileから生成するため、CHAT入力から`event_id`や`project_id`を受けない。同じsession / sequence / repository / streamをRetryした場合は同じevent_idになる。

Project routingは既存`.github/tgserver-zero-project-map.json`を使い、任意Project ID・任意URL・任意Commandを受けない。

## State boundary

Source/CI PASS、Gateway durable receipt、TGserver raw delivery、Meili search/readbackは別状態として扱う。Workflow successだけでTGserver searchable PASSへ昇格しない。最終E2Eは同じevent_idをTGserver ZERO Readerで検索し、Telegram correlation / index evidenceまで確認する。

## Host request correlation and on-demand retrieval (candidate PR159)

Use optional Canonical `request_id` only for an actually observed Host request. A producer or authorized CHAT relay must retain the original request ID along with its actual outcome and source evidence URL. A source artifact or SHA256 is not itself proof of a Telegram post. Existing server-core Host observation artifacts remain source authority; the server-core workflow and registered producer mapping must be connected by their owner before claiming automatic P008 capture. The current Docker log manifest has no P008 source; do not add an invented container. The existing owner-only relay can record a genuine current observation with the original request locator, but this is not a retroactive original Telegram event. No cross-repo credentials, new route, or historical replay are authorized by this candidate.

Reader: use the full request ID as query (automatic typed lookup), explicit event_id/hash/request_id/sha256 for strict lookup, or normal keywords/time windows. A bare 64-hex keyword uses the independent sha256 field, including artifact digests, while explicit event_id stays strict. A completed empty keyword identity scan falls back to a bounded scoped exact scan. Numeric time filters become available after metadata recovery; hitting the index cap is incomplete. For a raw-confirmed pending hit, retain the result and its source but do not claim complete index coverage. Canonical events are indexed only following Telegram delivery; ordinary legacy log behavior is retained.

### On-demand existing Host source fallback
When a P008/P015 exact request lookup is absent or incomplete, read the current existing `G-ACE-inc/server-core/operations/github-project-bounded-host.json` result_return registration via the already available GitHub connector, then match the exact request ID in its registered result Issues (observed #376/#380/#446). These are metadata-only original receipts. Read full protected stdout/stderr only via the existing owner-authorized private artifact recovery in `docs/GITHUB_PROJECT_CHAT_HOST_ROUTE.md` when actually admitted. Never treat a new receipt observation as original Telegram history or rerun the operation. This does not add credentials or direct cross-repository Reader authority. Automatic publication from the owning terminal result source is a separate source-owner integration.
