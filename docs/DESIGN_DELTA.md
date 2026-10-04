# TGserver ZERO Design Delta

## 2026-10-05 — Canonical Development Event webhook adapter

Baseline: `SPEC_v1.5.md` legacy ingest, conversation display and static routing contracts. Original baseline text is preserved.

Difference: add a signature-authenticated internal CloudEvent route with canonical event/schema validation, trusted source/repository mapping, immutable server-time checkpoint and confirmed Telegram-then-Meili completion. It uses a separate recovery identity from the legacy minute/message hash. Canonical raw events preserve their complete JSON in Telegram; legacy `text` display remains unchanged. Add exact-event search filters without replacing the central Reader.

Reason: the legacy fire-and-forget route cannot prove downstream raw/index completion or immutable-event retry. Existing Source indexes before Telegram and tolerates routing skips; the new route must not infer raw success from that acknowledgement. The existing Gateway and core router/batcher/limiter/indexer are reused.

Producer difference: reuse SQLite/readers but default canonical delivery to Gateway. Direct ingest is explicit migration only. Raw backup and unparsed IDE SQLite transfer are disabled because they can persist secrets/internal reasoning before redaction. The PC bridge transfers redacted visible-message projections with stable IDs and actual event time instead.

Evidence: canonical/HTTP/failure tests, existing npm regression, Python outbox retry/reopen tests, PC projection test, real PostgreSQL/Redis/HTTP/Meili laboratory integration. Provider Telegram is a test double in that integration; live runtime/client/PC/KB-MCP gates remain separate.

Applying commits: the feature-branch implementation commit touching this Delta and `src/ingest/development-ingest.ts`; exact SHA is tracked by Git history/PR.

Compatibility/rollback: legacy endpoints and Project mapping are retained; no provision/deploy/Secret changes occur. Disable Gateway routes to stop new deliveries while preserving queued/checkpoint data; explicit migration flag supports the prior collector path. Merge/deploy/switch/recovery require separate Master approval. Unknown raw outcomes retain at-least-once duplication risk and fail-closed crash-lock recovery.
