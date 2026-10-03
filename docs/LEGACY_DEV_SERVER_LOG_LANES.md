# Legacy TGserver development/server log lanes

This document applies only to the original TGserver log service based on `main` at `499d8077612a6acb6c34917f69ecb0ba77b5a2fe`.
It does not apply to the separate TGserver vNext service for the Astera App platform.

## Reserved lanes

- `P010` — `development-log`
  - Shared sink for GitHub Actions, development verification, test and debug logs.
  - All severities route to one Telegram forum topic: `10-Development`.
- `P011` — `system-log`
  - Shared sink for VPS, Docker, deploy, health, backup, security and other server/system operation logs.
  - All severities route to one Telegram forum topic: `11-SystemLog`.

Severity remains part of each log record and can still be used by `POST /search` filtering. The single-topic routing applies only to P010/P011. Existing P001-P006 keep their current severity-topic behavior.

`P007`, `P008` and `P009` are intentionally not assigned by this change. Master designated topic 10 and later as the available range for these shared development/server lanes.

Repository, workflow/run, job, commit SHA and environment identifiers belong in the log message/hint.

## GitHub read bridge

GitHub Actions may read the original TGserver through the existing HTTP API:

- `GET /health`
- `POST /search`

The bridge uses `P010` for development/CI logs and `P011` for system/server logs. It is read-only: it does not call `/ingest` or `/ingest/bulk` when retrieving logs.

The public base URL is runtime configuration and must not be fabricated or embedded until its exact legacy TGserver hostname is verified. A GitHub Actions repository variable named `LEGACY_TGSERVER_URL` is the canonical bridge input.

## Compatibility

`P001` through `P006` are unchanged. The HTTP ingest contract remains `POST /ingest` and `POST /ingest/bulk` with `project_id`, `severity`, `message`, optional `hint`, and `timestamp`.

`topics:provision` remains the live activation path. For fixed-topic projects it creates exactly one Telegram topic; for legacy projects it keeps the existing five-severity-topic behavior. Registry-only changes do not constitute live activation.
