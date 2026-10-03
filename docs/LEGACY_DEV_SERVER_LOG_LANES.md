# Legacy TGserver development/server log lanes

This document applies only to the original TGserver log service based on `main` at `499d8077612a6acb6c34917f69ecb0ba77b5a2fe`.
It does not apply to the separate TGserver vNext service for the Astera App platform.

## Reserved lanes

- `P007` — `development-ci`
  - Shared sink for GitHub Actions and development verification logs.
  - Existing severity routing is preserved: `P007_error`, `P007_warn`, `P007_info`, `P007_debug`, `P007_trace`.
- `P008` — `server-ops`
  - Shared sink for VPS / Docker / deploy / health / backup / security operation logs.
  - Existing severity routing is preserved: `P008_error`, `P008_warn`, `P008_info`, `P008_debug`, `P008_trace`.

Repository, workflow/run, job, commit SHA and environment identifiers belong in the log message/hint. No new routing semantics are introduced.

## Compatibility

`P001` through `P006` are unchanged. The HTTP ingest contract remains `POST /ingest` and `POST /ingest/bulk` with `project_id`, `severity`, `message`, optional `hint`, and `timestamp`.

The Telegram topics must be provisioned by the existing `topics:provision` mechanism before Telegram delivery is considered active. Registry-only changes do not constitute live activation.
