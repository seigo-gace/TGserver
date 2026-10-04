# TGS — Searchable Log Evidence Contract

## Scope

This contract applies only to the original/legacy TGserver log service. It does not apply to TGserver vNext for the Astera App platform.

## Purpose

`POST /search` is the canonical programmatic read path for development, CI and server/system verification logs. Chat-side tooling and GitHub Actions should query TGserver through this API instead of scraping Telegram topics.

Telegram remains the persistent log store. Meilisearch is a rebuildable search index.

## Ingest contract

Existing required fields are unchanged:

- `project_id`
- `severity`: `error | warn | info | debug | trace`
- `message`
- optional `hint`
- optional `timestamp`

Optional searchable evidence metadata:

- `source` — producer class, e.g. `github-actions`, `vps`, `docker`
- `repo` — repository identity
- `branch` — source branch/ref
- `workflow` — workflow or verification flow name
- `run_id` — GitHub/server/debug run identifier
- `module` — subsystem/module identifier

Metadata fields are optional, trimmed strings, maximum 256 characters, and control characters are rejected.

## Search contract

`POST /search` accepts:

- `query`
- `project_id`
- `severity`
- `from`
- `to`
- `source`
- `repo`
- `branch`
- `workflow`
- `run_id`
- `module`

All supplied filters are combined with AND. Results are sorted by `timestamp` descending.

Example:

```json
{
  "query": "deadline",
  "project_id": "P006",
  "severity": "error",
  "source": "github-actions",
  "repo": "seigo-gace/Deterministic-Japanese-Parser-MCP",
  "workflow": "CI",
  "run_id": "37122756038",
  "module": "retrieval-router",
  "from": "2026-10-03T00:00:00Z",
  "to": "2026-10-03T23:59:59Z"
}
```

## Durability and indexing order

The required order is:

1. sanitize/classify
2. resolve the existing project/severity Telegram route
3. Telegram batch delivery succeeds
4. receipt/dedup state is marked durable
5. the same log is submitted to Meilisearch

A log must not become searchable before its Telegram delivery succeeds.

Meilisearch failure after Telegram durability is recoverable and must not trigger Telegram re-send. Telegram is the persistent source; Meilisearch is the search accelerator.

## Project/topic allocation

This change does not allocate new project IDs and does not reserve Telegram topic numbers. Existing `storage-registry.json` + `topics:provision` behavior remains authoritative: logical projects route by `project_id` and severity to provisioned Telegram topics.

## GitHub/Chat usage

GitHub Actions or other bridge code should attach the evidence metadata above at ingest time. Chat-side verification should retrieve only the needed evidence through `/search`, normally filtering by `repo`, `branch`, `workflow`, `run_id`, and optionally `severity`/`module`.

Secrets must not be placed into searchable metadata fields or log messages. Existing sanitization/redaction obligations remain in force.
