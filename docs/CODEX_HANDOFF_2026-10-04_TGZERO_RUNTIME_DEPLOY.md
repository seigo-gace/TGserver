# CODEX Handoff — TGserver ZERO Runtime Deploy

Date: 2026-10-04
Scope: TGserver ZERO only. TGserver vNext is out of scope.

## Purpose

Deploy the already-merged TGserver ZERO Current source to the live VPS runtime so TGserver's own P001 self-log is actually persisted to Telegram, then continue the prioritized producer rollout.

## GitHub Current

- Repository: `seigo-gace/TGserver`
- PR #19: MERGED
- PR #19 feature HEAD: `be21f382f3b6ffac50fc23a16e1bbfcf497f0c93`
- PR #19 source CI: TGS CI #321 / workflow run `37204905083` = SUCCESS
- PR #19 merge commit on main: `40fc8a2a9786c9364ce3b1603337a467ad00e996`
- Main now contains `src/runtime/self-log.ts` and its `IngestPipeline` wiring.

## Confirmed Root Cause

TGserver's own log was not appearing in Telegram because the live TGserver runtime had not been updated to the merged ZERO source.

Last recorded live TGserver runtime source HEAD before this handoff:

`6f1cfcaf6d138cf74c8260e56c139446ccc445e1`

Therefore Source/CI PASS did not imply live P001 delivery.

## Self-log Contract Now in Main

`IngestPipeline` creates `TgserverSelfLogger` and emits `runtime_started` through a microtask when the runtime pipeline is constructed.

The self-log record is fixed to:

- `project_id=P001`
- `hint=tgserver-runtime`
- severity `info` for `runtime_started`

Self-log entries use the normal ZERO ingest path while recursion is blocked by `isTgserverSelfLog()`.

Telegram delivery remains batched/non-blocking. A receipt is marked only after Telegram flush succeeds, and Meilisearch correlation is updated with Telegram message ID(s) after that successful flush.

## Live Runtime Authority / Safety Boundary

Known production contract:

- Production residency: Docker Compose
- Local health: `GET http://127.0.0.1:3000/health`
- Ingest: `POST /ingest`, `POST /ingest/bulk`
- Search: `POST /search`
- Durable raw-log authority: Telegram
- Rebuildable search index: Meilisearch

Do not use host `npm run start` as production residency.

## Critical Runtime State That Must Not Be Lost

Live Telegram Topic provisioning has already completed:

- expected=65
- present=65
- missing=0
- duplicate scoped IDs=0
- P006-P013 newly provisioned topics already exist

The repository snapshot `.tgs-state/topics.json` is NOT the authority for this live state and may be older/incomplete. Do not overwrite a newer live `.tgs-state/topics.json` from Git checkout without readback and preservation.

Before any checkout/pull/rebuild on VPS, read back:

1. target repository path and identity;
2. current branch/revision;
3. `git status --short --branch`;
4. live `.tgs-state/topics.json` state and whether it differs from Git;
5. current Docker Compose service/container state;
6. current `/health` result.

If there are uncommitted/local-only runtime state changes, do not discard/reset them.

## Next Runtime Acceptance

The next CODEX unit should stop only after evidence distinguishes all of these states:

1. GitHub main revision selected for deploy;
2. live runtime updated from that confirmed revision;
3. `tgs` container healthy;
4. P001 `runtime_started` created after the new runtime starts;
5. P001 event searchable in Meilisearch;
6. the same event has Telegram raw correlation (`telegram_message_id` / `telegram_message_ids`) proving Telegram persistence;
7. no Topic reprovisioning occurred;
8. vNext, Cloudflare, Secrets and provider resources were not changed.

Health 200 alone is not Runtime PASS.

## Priority After TGserver Self-log Runtime PASS

Master priority order:

1. TGserver
2. debugAI
3. Astera-v8
4. Deterministic Japanese Parser MCP
5. ModuleCatalog
6. Asteria
7. remaining projects afterward

For the projects already inspected in this work, Producer Source often exists and the likely remaining boundary is runtime deployment/verification rather than duplicate producer implementation. Re-check each project's Current Authority and exact GitHub revision before mutation.

## Current Known Producer Notes

- debugAI P004/P005: producer source already exists; live runtime was previously older than source.
- Astera-v8 P002: producer/outbox/source wiring already exists in main; runtime state must be verified.
- DJPMCP P006: async bounded producer is the canonical reuse source and has prior real runtime/index evidence; current runtime promotion path must use current SHA, not an old default.
- ModuleCatalog P012: producer source/test/CI already passed on its producer branch; runtime still needs verification.
- Asteria P007: producer source/CI already passed; runtime send/raw/index/reader verification remains.

Do not create duplicate producer paths before checking the existing implementation.

## Explicitly Not Completed Yet

- VPS deploy of TGserver merged main: NOT_EXECUTED
- P001 new-runtime Telegram raw persistence: NOT_VERIFIED
- P001 new-runtime index correlation: NOT_VERIFIED
- prioritized cross-project runtime rollout: NOT_COMPLETED
- historical server-log backfill replay: NOT_IMPLEMENTED / NOT_EXECUTED
- >1-page final multi-page ZERO E2E: NOT_EXECUTED after current runtime deploy

This handoff is a checkpoint, not a PASS declaration for the runtime.
