# TGserver ZERO — Project Integration / 実利用指示書

## この文書の目的

各ProjectのAI / Developerが、TGserver ZEROを勝手に別方式へ作り替えず、GitHub経由でDevelopment EvidenceとRuntime LogをChatGPTから直接取得できるようにするための実利用指示書です。

**TGserver ZEROのSource Registry / Reader Map / Project導入境界は本書を正とします。**

## 絶対境界

1. 対象は**TGserver ZERO**です。TGserver vNextを使いません。
2. TGserver ZEROのCloudflare Access Service Tokenを各Projectへ複製しません。
3. 各ProjectからTGserver APIを直接叩くReaderを新設しません。
4. Runtime Log検索は`seigo-gace/TGserver`の中央Readerだけを使います。
5. Project側は自分のSource / Test / Build / VerifyだけをGitHub Actionsで実行します。
6. Issue本文から任意Shell Commandを受け取りません。
7. Server restart / deploy / recreate / Secret / Provider変更はDevelopment ProbeやTGserver ZERO Readerから実行しません。
8. Project ID、Topic、Runtime値を推測しません。
9. Source Registry登録とRuntime Topic / Producer接続 / 実Log送信成功を同一視しません。

## 完成後の標準Flow

```text
ChatGPT
  |
  +-- Source / Test / Buildが必要
  |     -> 対象Repositoryに [DEV-PROBE] Issue
  |     -> 対象Repositoryの owner-only Development Probe
  |     -> Actions Job Log / Artifact
  |     -> ChatGPTが直接確認
  |
  +-- Runtime / Server Logが必要
        -> seigo-gace/TGserver に [TGZERO] Issue
        -> TGserver ZERO Search Bridge
        -> Cloudflare Access -> legacy POST /search
        -> sanitized Artifact
        -> ChatGPTが直接確認
```

MasterがTerminalからLogをコピーしてCHATへ貼る操作は、上記で取れないEvidenceだけに限定します。

---

# 1. Current TGserver ZERO Project Registry

## Group配置

| Group | Role | Source project count | Source capacity state |
|---|---|---:|---|
| `G001` | 初代TGserver ZERO Group | 10 | 10/10 |
| `G002` | `TGserver 1st` | 3 | 3/10 |

1 Groupの正規上限は10 Projectです。これは10 Project × 5 severity = 50 bufferを上限にする既存設計に基づきます。G001へ11件目以降を詰め込まず、G002へ静的配置します。

`G002 / TGserver 1st`はMasterが新規作成し、Source Registryへ登録済みです。ただし、Telegram severity Topic provision / Producer接続 / 実Log送信成功は別Runtime Evidenceで確認します。

## Project登録

| Repository / Project | stream | project_id | Group | Current Source state |
|---|---|---:|---|---|
| `seigo-gace/TGserver` | `default` | `P001` | G001 | registered |
| `seigo-gace/astera_v8` | `default` | `P002` | G001 | registered |
| `seigo-gace/debug-ai` | `runtime` | `P004` | G001 | registered |
| `seigo-gace/debug-ai` | `kb` | `P005` | G001 | registered |
| `seigo-gace/Deterministic-Japanese-Parser-MCP` | `default` | `P006` | G001 | registered |
| `seigo-gace/asteria` | `default` | `P007` | G001 | registered |
| `G-ACE-inc/server-core` | `default` | `P008` | G001 | registered |
| `ai-core` | — | `P009` | G001 | Source Registry registered; GitHub Repository authority not found, Reader map pending |
| `seigo-gace/astera-app` | `default` | `P010` | G001 | registered |
| `seigo-gace/Libral-Vault` | `default` | `P011` | G002 | registered |
| `seigo-gace/modular-catalog` | `default` | `P012` | G002 | registered |
| `seigo-gace/webhook-gateway` | `default` | `P013` | G002 | registered |

`P003`は通常Development / Server中央Reader mapへ自動追加しません。

### Central Reader Map

GitHub Repository authorityが確認できるProjectだけを`.github/tgserver-zero-project-map.json`へ登録します。

```text
seigo-gace/asteria        -> default -> P007
G-ACE-inc/server-core     -> default -> P008
seigo-gace/astera-app     -> default -> P010
seigo-gace/Libral-Vault   -> default -> P011
seigo-gace/modular-catalog -> default -> P012
seigo-gace/webhook-gateway -> default -> P013
```

`ai-core=P009`はWorkspace ProjectとしてSource Registryへ登録済みですが、Current GitHub Repository authorityが確認できないため、架空Repository名をReader Mapへ追加しません。

## 未登録Repository

上表以外のCurrent TGserver ZERO Registryへ存在しないRepositoryは、**別ProjectのP番号を流用してはいけません。**

実利用開始には次を順番に行います。

1. TGserver ZERO側で新しいProject identifierを決定する。
2. Log category / severity / retention / failure handlingをProject Authorityで決める。
3. ZERO Registryへ登録する。
4. Group capacityに従って配置する。
5. 必要Topicをprovisionする。
6. Producer側を接続する。
7. 実送信Evidenceを確認する。
8. GitHub Repository authorityがある場合だけ中央Reader Mapへ追加する。
9. 中央Readerで実検索し、検索可能Evidenceを確認する。

---

# 2. 各ProjectへDevelopment Probeを導入する手順

Template:

`docs/templates/dev-probe.yml`

対象ProjectのAIはTemplateをそのまま完成扱いしてはいけません。Template内の`Project canonical verify`を、**そのProjectに既に存在する正規Test / Verify entry**へ置き換えます。

## Project AIが必ず行う順序

1. Currentの「Notion活用の大原則」を適用する。
2. `server-core/README.md` -> `docs/LOAD_SCOPE.md` -> 必要Authorityを読む。
3. 対象Project README / Design / Current Branch / CI / Test entryを読む。
4. 既存のCanonical verify commandを特定する。
5. 新しいTest Frameworkを作らず、既存commandを再利用する。
6. `docs/templates/dev-probe.yml`を対象Repoの`.github/workflows/dev-probe.yml`へ移植する。
7. Issue本文からcommandを渡せる実装を作らない。
8. 必要なsetupだけProject固有で追加する。
9. Test output / reportが既に生成される場合だけArtifact対象へ追加する。
10. PR / CIでProbe workflowと既存Testが壊れていないことを確認する。

## `[DEV-PROBE]` Issueの役割

Issueは**実行要求だけ**です。

Issue本文でShell、Script path、URL、Secret、Deploy先等を自由指定できる形にしません。Project側Workflowが実行するCommandはRepository Sourceで固定します。

良い例:

```text
Title: [DEV-PROBE] verify current source
Body: Verify current source and return GitHub Actions evidence.
```

禁止例:

```text
run: "docker rm -f ..."
command: "curl ... | sh"
```

---

# 3. ChatGPTがTGserver ZERO Logを取得する方法

ChatGPTは対象Project RepositoryへCloudflare Secretを追加しません。

代わりに`seigo-gace/TGserver`へ次の形式のIssueを作成します。

```json
{
  "kind": "tgserver-zero-search",
  "repo": "seigo-gace/debug-ai",
  "stream": "runtime",
  "query": "",
  "severity": "error",
  "from": null,
  "to": null,
  "purpose": "verify runtime failure after source test"
}
```

Title:

```text
[TGZERO] debug-ai runtime error verification
```

成功時:

1. GitHub Actionsが`GET /health`を確認する。
2. 既存legacy`POST /search`を実行する。
3. Resultをsanitizeする。
4. 3日Artifactを作る。
5. IssueへRun / Artifact / hit数を記録する。
6. Issueをcloseする。
7. ChatGPTがJob Log / Artifactを取得してSource Evidenceと比較する。

失敗時はIssueを自動closeしません。

Source Registryへ登録済みでも、Producer未接続・Topic未作成・実送信未実施なら検索結果0件はあり得ます。0件だけでRegistry失敗と断定しません。

---

# 4. Project別利用指示

## TGserver

- Development Probe: TGserver自身のCurrent `npm test`をAuthority確認後に使用する。
- Runtime Log: `repo=seigo-gace/TGserver`, `stream=default`。
- ZERO Reader自身の障害ではWorkflow Job Logも同時に確認する。

## Astera v8

- Development Probe: Astera v8側Current Authorityで確定しているVerify entryだけを使用する。
- Runtime Log: `repo=seigo-gace/astera_v8`, `stream=default`。
- `P002`のProducer実接続はProject側Evidenceで確認する。

## debug-ai

- Development Probe: debug-ai Current AuthorityのCanonical verifyを使用する。
- Runtime Log: `stream=runtime` -> `P004`。
- KB Log: `stream=kb` -> `P005`。
- stream省略は禁止する。

## Deterministic Japanese Parser MCP

- Development Probe: DJPMCP Current AuthorityのCanonical verifyを使用する。
- Runtime Log: `repo=seigo-gace/Deterministic-Japanese-Parser-MCP`, `stream=default` -> `P006`。

## AsteriaAI

- Repository: `seigo-gace/asteria`。
- Reader Map: `default -> P007`。
- Astera v8 `P002`へ相乗りさせない。
- Topic provision / Producer接続 / 実Log送信は別検証。

## server-core

- Repository: `G-ACE-inc/server-core`。
- Reader Map: `default -> P008`。
- server-coreはRule Authorityであり、TGserverを実行主体として扱わない。Runtime Logを送る場合もProject Integrationとしてのみ接続する。

## ai-core

- Source Registry: `P009 / G001`。
- Current GitHub Repository authorityは未確認。
- Repository authorityが確認できるまで中央Reader Mapに架空Repo名を追加しない。
- Producer / Topic / Runtime接続は`NOT_VERIFIED`。

## Astera App

- Repository: `seigo-gace/astera-app`。
- Reader Map: `default -> P010`。
- Source/Test EvidenceはAstera App自身のGitHub Actions、Runtime LogはTGserver ZERO Readerを使う。

## Libral Vault

- Repository: `seigo-gace/Libral-Vault`。
- Source Registry / Reader Map: `default -> P011 / G002`。
- Source登録は完了。G002 Topic provision / Producer接続 / 実Log送信は別検証。

## modular-catalog

- Repository: `seigo-gace/modular-catalog`。
- Source Registry / Reader Map: `default -> P012 / G002`。
- Source登録は完了。G002 Topic provision / Producer接続 / 実Log送信は別検証。

## webhook-gateway

- Repository: `seigo-gace/webhook-gateway`。
- Source Registry / Reader Map: `default -> P013 / G002`。
- Source登録は完了。G002 Topic provision / Producer接続 / 実Log送信は別検証。

## その他のProject

TGserver ZERO Registry未登録なら、既存P番号へ勝手に相乗りさせず、Group capacityを確認して新規Project IDを正式登録します。

---

# 5. Read-only Server Probe方針

Read-only Server Probe案は採用しますが、TGserver ZERO Readerへ任意Server Command実行能力を混ぜません。

許容するProbe operationは固定ID方式だけです。

```text
PROJECT_STATE
RUNTIME_HEAD
DOCKER_STATUS
HEALTH
RECENT_LOGS
PORT_STATUS
DISK_USAGE
SERVICE_STATUS
```

これらを実Serverで動かす実行Owner / Endpoint / Credential / Runtime deploymentは別Authorityで決定・実装・検証する必要があります。

**TGserver ZERO GitHub BridgeはServer command execution機能を持ちません。**

GitHubから任意CommandをVPSへ渡す実装、Docker socketを無制限に公開する実装、SSH keyを各Projectへ配布する実装は禁止します。

---

# 6. 各Project Chatへ渡す実利用指示

以下を対象Projectの開発CHATへ渡します。

```text
このProjectへTGserver ZERO / GitHub Development Evidence連携を導入する。

最初にCurrentの「Notion活用の大原則」を適用し、server-core/README.md -> docs/LOAD_SCOPE.md -> 今回必要なAuthority -> 対象Project README/Authorityを確認すること。

TGserver ZERO側Authority:
- seigo-gace/TGserver
- README_ZERO.md
- docs/TGSERVER_ZERO_PROJECT_INTEGRATION.md
- docs/templates/dev-probe.yml

目的:
ChatGPTがServerを直接操作できない場合でも、Source/Test/Build/CI Evidenceは対象RepoのGitHub Actionsから、Runtime LogはTGserver ZERO中央Readerから直接取得できるようにする。

実装Rule:
1. 対象Projectの既存Canonical Test/Verifyを再利用する。新しい検証系を勝手に作らない。
2. docs/templates/dev-probe.ymlを参考に、対象Repoへowner-onlyの.github/workflows/dev-probe.ymlを実装する。
3. Issue本文から任意Shell Commandを受け取らない。実行CommandはRepository Sourceに固定する。
4. TGserver ZEROのCloudflare Secretを対象Repoへ複製しない。
5. Runtime Log検索はseigo-gace/TGserver中央Readerだけを使う。
6. Current TGserver ZERO mapにRepositoryが無い場合、P番号を推測しない。
7. Source Registry登録済みでもProducer / Topic / Runtime Log送信は別Evidenceで検証する。
8. main merge / Production deploy / Provider / Secret / Runtime変更は各AuthorityのApproval Boundaryを守る。
9. Source/Test/CI/Runtimeを別状態で報告する。
10. README/必要Documentを更新し、実利用方法をProject側にも残す。
11. 実際のGitHub Actions Evidenceまで確認し、未実行をPASSにしない。
```

---

# 7. 完成判定

Projectごとの導入完了は次の全条件が必要です。

```text
PROJECT_AUTHORITY_READ=PASS
CANONICAL_VERIFY_REUSED=PASS
DEV_PROBE_SOURCE=IMPLEMENTED
DEV_PROBE_CI=PASS
TGZERO_PROJECT_REGISTERED=PASS or NOT_REQUIRED_FOR_SOURCE_ONLY
TGZERO_GROUP_ASSIGNED=PASS when runtime log is required
TGZERO_TOPIC_PROVISION=VERIFIED when runtime log is required
TGZERO_PRODUCER=VERIFIED when runtime log is required
TGZERO_SEARCH=PASS when runtime log is required
SECRET_DUPLICATION=NONE
ARBITRARY_SERVER_COMMAND=NONE
PROJECT_DOCS=UPDATED
```

1つでも未確認ならその項目は`NOT_VERIFIED`のままです。
