# GitHub ↔ TGserver Evidence Bridge

## Purpose

TGserverをLog / Evidenceの正本として維持したまま、GitHub Actionsから必要範囲だけREAD ONLYで取得するための共通導入契約。

ChatGPT / Codex / Cursor等のAIが1 Turn内で長時間pollし続ける構成を避ける。長時間処理のLogはTGserverへ残し、AIはGitHub Actionsの短いRun/Artifactだけをreadbackする。

## Architecture

```text
Project / Server Runtime
  -> TGserver ingest
  -> Telegram-backed storage / index
  -> TGserver /search
  -> GitHub Actions READ ONLY reader
  -> sanitized artifact / bounded job summary
  -> AI readback
```

TGserverがData Authority。GitHub Artifactは短期の検証用copyであり、正本に昇格しない。

## Existing shared routes

Current source registry defines:

- P004 `debug-ai-runtime`
- P005 `debug-ai-kb`
- P006 `deterministic-japanese-parser-mcp`
- P007 `gace-development`
- P008 `gace-server`

P007/P008 are shared routes for Master development work and server-operation evidence. Each route follows the existing severity-topic convention (`error`, `warn`, `info`, `debug`, `trace`) when provisioned.

Source registration is not Runtime verification. Actual Telegram Topic creation must be verified separately.

## Consumer files

Copy these into the consumer repository:

- `clients/github-actions/tgserver-read-evidence-template.yml` -> `.github/workflows/tgserver-evidence-read.yml`
- `clients/github-actions/tgserver-evidence-query.example.json` -> `.github/tgserver-evidence-query.json`

Then set only the required GitHub configuration:

Repository variable:

- `TGSERVER_BASE_URL` — exact HTTPS public TGserver base URL.

Optional Secrets, only when the public route requires them:

- `TGSERVER_CF_ACCESS_CLIENT_ID`
- `TGSERVER_CF_ACCESS_CLIENT_SECRET`
- `TGSERVER_API_TOKEN`

Secret values must never be committed or printed.

## Query contract

`.github/tgserver-evidence-query.json`:

```json
{
  "queries": [
    {
      "purpose": "runtime-verification",
      "project_id": "P004",
      "query": "debug-ai",
      "limit": 50
    }
  ]
}
```

Rules:

- 1..20 queries per run;
- `project_id` must be `P` + digits;
- query max 256 chars;
- limit 1..100;
- one Actions run max 5 minutes;
- only `/health` and `/search` are permitted;
- `/ingest`, `/ingest/bulk`, provisioning, delete, repair, promotion and other mutation endpoints are forbidden in this lane.

## Safety

The template:

- enforces HTTPS;
- uses bounded connect/request timeouts;
- caps result count;
- removes bearer values and secret-like fields before Artifact creation;
- keeps Artifact only 3 days;
- does not mutate Project Source;
- does not mutate TGserver;
- does not create Telegram Topics;
- does not print credential values.

If TGserver returns no result, the lane reports zero hits. It must not invent evidence.

## Project routing

Use dedicated Project IDs when an existing route has a distinct responsibility. Reuse the shared routes only for their intended responsibility:

- P007: cross-project development execution / CI / investigation evidence that is not already owned by a dedicated Project route;
- P008: server/runtime/operations evidence that is not already owned by a dedicated Project route.

When a Project already owns a dedicated route (for example DebugAI P004/P005), use that dedicated route first. Do not duplicate the same Log into multiple routes without a clear reason.

## Topic expansion

New Topics / Projects are allowed only when responsibility, naming, retention, failure handling and search benefit are defined. Do not add topics merely because capacity exists.

`storage-registry.json` is the Source registration authority. Runtime Topic IDs remain Runtime state and require live readback.

## Completion gate

A consumer integration is complete only when all of these are true:

```text
SOURCE_WORKFLOW_PRESENT=YES
QUERY_CONFIG_PRESENT=YES
PUBLIC_BASE_URL_CONFIGURED=YES
AUTH_CONFIGURED=YES/NOT_REQUIRED
HEALTH_FROM_GITHUB=PASS
SEARCH_FROM_GITHUB=PASS
SANITIZED_ARTIFACT=PASS
NO_MUTATION=PASS
```

Workflow syntax success alone is not Runtime PASS.
