# Legacy TGserver development/server log lanes

This document applies only to the original TGserver log service based on `main` at `499d8077612a6acb6c34917f69ecb0ba77b5a2fe`.
It does not apply to the separate TGserver vNext service for the Astera App platform.

## Reserved lanes

- `P010` — `development-log`
  - Shared sink for GitHub Actions, development verification, test and debug logs.
  - Existing severity routing is preserved: `P010_error`, `P010_warn`, `P010_info`, `P010_debug`, `P010_trace`.
- `P011` — `system-log`
  - Shared sink for VPS, Docker, deploy, health, backup, security and other server/system operation logs.
  - Existing severity routing is preserved: `P011_error`, `P011_warn`, `P011_info`, `P011_debug`, `P011_trace`.

`P007`, `P008` and `P009` are intentionally not assigned by this change. Master designated `P010` and later IDs as the allocation range for these shared development/server lanes.

Repository, workflow/run, job, commit SHA and environment identifiers belong in the log message/hint. No new routing semantics are introduced.

## GitHub read bridge

GitHub Actions may read the original TGserver through the existing HTTP API:

- `GET /health`
- `POST /search`

The bridge uses `P010` for development/CI logs and `P011` for system/server logs. It is read-only: it does not call `/ingest` or `/ingest/bulk` when retrieving logs.

The public base URL is runtime configuration and must not be fabricated or embedded until its exact legacy TGserver hostname is verified. A GitHub Actions repository variable named `LEGACY_TGSERVER_URL` is the canonical bridge input.

## Compatibility

`P001` through `P006` are unchanged. The HTTP ingest contract remains `POST /ingest` and `POST /ingest/bulk` with `project_id`, `severity`, `message`, optional `hint`, and `timestamp`.

The Telegram topics must be provisioned by the existing `topics:provision` mechanism before Telegram delivery is considered active. Registry-only changes do not constitute live activation.
