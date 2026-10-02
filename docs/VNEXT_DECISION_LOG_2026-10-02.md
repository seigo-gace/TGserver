# TGS vNext — Decision / Turn Log

Status: ACTIVE / append-only during vNext design and implementation
Date started: 2026-10-02 JST
Branch: `feat/tgserver-vnext-capability-20261002`

## Recording rule

Every substantive TGserver vNext turn must be recorded here and in the dedicated Notion authority page. When a turn changes architecture, commercial contract, bootstrap topology, API contract, security, operations, or rollout, the corresponding focused design document must also be updated in the same turn or the gap must be explicitly marked PENDING.

Do not record Consumer-specific implementation logic. Downstream requirements may only be retained as generic TGserver capabilities.

## 2026-10-02 — vNext scope and isolation

- Existing `main` runtime remains unchanged during development.
- vNext work is isolated on `feat/tgserver-vnext-capability-20261002`.
- No deploy, runtime switch, merge, production group mutation, or current bot rotation before explicit approval.
- Telegram 2026 capability audit, current-source audit, public GitHub prior-art survey, architecture baseline, and commercial API baseline were created.

## 2026-10-02 — Telegram capability direction

- Provider abstraction candidate: Hosted Bot API / Local Bot API / optional future MTProto.
- `chat_id + message_id` is the minimum exact Telegram message locator.
- Forum topic lifecycle, batch delete/copy/forward, Local Bot API, current file primitives, Member Tags and human-navigation hashtags were evaluated.
- Telegram human-navigation features are not machine-search authority.
- Meilisearch remains rebuildable derived search, not payload authority.

## 2026-10-02 — reliability direction

- Current SPEC intent and current ingest implementation have a Telegram-first consistency gap that must be resolved before vNext completion.
- Candidate vNext primitives include Durable Delivery Ledger, idempotency, ambiguous-ack reconciliation, DLQ, deterministic reindex, integrity manifest, replica repair, and tombstone-first cleanup.
- Telegram committed payload, durable operation state, routing registry, search index, and cache/coordination have separate authority roles.

## 2026-10-02 — scale and routing direction

- Multi-group pool and multi-topic generation/rotation are adopted as generic capability direction.
- One logical owner/namespace/stream may map to multiple topic generations without changing the caller contract.
- Group/topic placement must be controlled by TGserver registry and APIs, not Consumer hardcoding.
- Hierarchical scheduling candidate: provider/global -> bot -> chat/group -> class/priority -> tenant fairness.

## 2026-10-02 — public API/commercial direction

- Target is not a simple Telegram drive clone. TGserver should expose durable Event / Object / Search infrastructure backed by Telegram.
- Native TGserver API remains canonical; S3 and WebDAV are compatibility adapters.
- Generic multi-tenancy, scoped API credentials, provider health, reconciliation, metrics and operations are part of the commercial direction.
- Public reference patterns reviewed include S3/WebDAV gateways, multi-bot pools, Local Bot API, Control/Data Plane split, cache, replication, self-heal, durable journals and reconciliation.

## 2026-10-02 — storage commercial model fixed

- Storage product model is monthly / annual flat-rate subscription.
- Customer-facing storage entitlement is unlimited.
- Usage telemetry remains for operations, abuse/anomaly detection, capacity planning, fairness, provider protection, troubleshooting and expansion; it is not usage billing.
- Ordinary capacity growth is absorbed by topic rotation, group expansion, provider/bot expansion, placement and backpressure rather than a normal customer storage quota.

## 2026-10-02 — API-first bootstrap fixed

- Routine TGserver operations should be executable through authenticated APIs after Telegram bootstrap resources exist.
- Telegram group creation itself remains an external bootstrap boundary where bot APIs cannot create the supergroup.
- Initial isolated vNext topology: 7 forum supergroups: OPS, EVENT, OBJECT, REPLICA, TEST, SPARE-01, SPARE-02.
- Initial isolated vNext bot topology: 2 new bots, primary plus secondary/failover; current main bot remains untouched.
- Additional groups/bots are added from measured 429/flood-wait, queue latency, lane contention, group/topic growth, provider health and recovery backlog rather than arbitrary counts.

## 2026-10-02 — downstream requirement abstraction

- Downstream requirements were considered only as generic TGserver primitives: multi-topic growth, exact locator return, metadata/tags, search/placement separation, route stability, multi-group pools, file/event lane isolation and API addressability.
- No downstream Product name, user model, project model, billing rule, workflow state or business logic is part of TGserver core.

## 2026-10-02 — sales channel boundary fixed

- Commercial sales/purchase entry point is an external application/control plane.
- TGserver does not implement checkout UI, payment collection, price calculation or subscription settlement.
- TGserver must expose generic commercial provisioning APIs that an authorized sales/control plane can call after a successful purchase or entitlement change.
- Required generic lifecycle capabilities include tenant provision, namespace provision, credential issue/rotate/revoke, entitlement activate/suspend/resume/revoke, route allocation, service status and audit correlation.
- Customer purchase does not create one Telegram Group per customer. Customers/tenants are isolated logically while Telegram groups remain shared infrastructure pools managed by TGserver.
- Normal callers do not receive raw Telegram group/topic/message identities; authorized admin/debug APIs may expose locators for recovery.
- This external-sales-channel contract must remain generic so a future second sales channel can call the same TGserver Control API.
