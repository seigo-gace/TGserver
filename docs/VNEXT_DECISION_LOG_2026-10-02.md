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

## 2026-10-02 — complete improvement design / server-core governance

Master requested that all decisions from this CHAT, public-source component reuse, design, logic, architecture and architect-level boundaries be consolidated into Repository authorities before implementation.

### server-core authorities read before design mutation

- `G-ACE-inc/server-core/README.md`
- `G-ACE-inc/server-core/docs/LOAD_SCOPE.md`
- `G-ACE-inc/server-core/CORE.md`
- `G-ACE-inc/server-core/SERVER_CORE_PROTOCOL.md`
- `G-ACE-inc/server-core/docs/PROJECT_INTEGRATION_RULES.md`
- `G-ACE-inc/server-core/docs/AUTO_COMMIT.md`
- `G-ACE-inc/server-core/docs/PROJECT_TEMPLATE.md`
- `G-ACE-inc/server-core/docs/STORAGE_LIFECYCLE.md`

Applied rules:

- reuse order = direct reuse -> config/type adjustment -> thin adapter -> common extraction -> new implementation;
- Current source / Design Baseline / Design Delta / Target Design are separate authorities;
- Design history is not rewritten to imitate current code;
- Project-specific design remains in TGserver, not server-core;
- production runtime uses Docker Compose as standard;
- Secret/provider resource mutation stays behind Master approval;
- unknown/unverified runtime values remain NOT_VERIFIED;
- Documentation Gate is mandatory.

### complete Target Design created

`docs/VNEXT_ADDITIONAL_IMPROVEMENT_DESIGN.md` now defines:

- final purpose and product boundary;
- current-code reuse map;
- server-core Part -> Feature -> Component -> System -> Application System architecture;
- logical and deployment architecture;
- Durable Control Store authority;
- generic tenant/namespace/route identity;
- Telegram structured locator;
- initial 7 Group / 2 Bot topology;
- Group and Topic state machines;
- routing, placement and hierarchical scheduling logic;
- Hosted/Local provider architecture and optional MTProto audit boundary;
- object direct/chunk transport, Manifest v2, integrity and encryption direction;
- Event flow with Telegram-first semantics;
- Durable Operation Ledger, idempotency and ambiguous acknowledgement handling;
- tombstone deletion / GC;
- replication / failover / self-heal;
- L1/L2 cache and range download;
- exact/structured/full-text/human-navigation search planes;
- Member Tag / hashtag / Rich Message human-navigation adapter;
- multi-tenant auth/scopes;
- external sales/control-plane provisioning contract;
- unlimited-storage internal scale model;
- Native/Data/Control/Admin APIs;
- S3/WebDAV adapters;
- reconciliation, reindex, metrics, error contract, failure matrix, security and backpressure;
- bootstrap, legacy compatibility, cutover, test architecture and implementation order;
- benchmark-gated runtime values and completion definition.

### formal Design Delta created

`docs/VNEXT_DESIGN_DELTA.md` records D-001..D-025 instead of overwriting v1.5 history. Major deltas include:

- current Meili-first/fire-and-forget ingest -> Ledger + Telegram-first + derived index;
- receipt cache -> durable idempotency/operation state;
- single limiter -> provider/bot/group/class/tenant scheduler;
- static Project routing -> generic route/group pool/topic generation;
- JSON runtime registry -> durable registry;
- one Bot -> provider/bot pool;
- Hosted-only assumptions -> capability-driven Hosted/Local providers;
- fixed 19MiB transport -> direct or chunked layout;
- manifest v1 -> generic manifest v2 with checksums/locators;
- Consumer-specific one-user/one-topic -> generic tenant/namespace/route;
- one storage group -> multi-group pools;
- logical delete -> tombstone/cleanup state;
- no replica/cache -> optional replica/self-heal and rebuildable L1/L2;
- old endpoints -> versioned Native `/v1` + compatibility adapters;
- no generic provisioning -> channel-neutral Control API;
- no formal commercial profile -> flat monthly/annual unlimited entitlement;
- no ambiguous-ack state -> evidence-based reconciliation;
- no standard protocol adapters -> S3/WebDAV over Native Core.

### public-source component reuse/license gate

License and repository metadata were rechecked before declaring component reuse.

Direct/possible component candidates:

- `tdlib/telegram-bot-api`: BSL-1.0, official Local Bot API sidecar; do not reimplement.
- `yagop/node-telegram-bot-api`: MIT, Provider Adapter client candidate; current TGS uses `^1.1.2`, latest audited release is 2.1.0, so migration is isolated and compatibility-tested rather than blind dependency bump.
- `tgdrive/teldrive`: MIT, exact file-level Part reuse only after per-file compatibility/security review.
- `golang-design/tgstore`: MIT, small object/concurrency Part candidate after review.
- `apache/opendal`: Apache-2.0, Provider/Layer/Capability pattern and optional component candidate.

Code reuse prohibited by default, design comparison only:

- `aahl/tgnas`: GitHub license metadata null.
- `mostafa-binesh/TelegramS3`: license metadata null.
- `realldz/tele-drive`: license metadata null.
- `xxxsen/tgfile`: license metadata null.
- `hoangvu12/telegram-s3`: prior audit No-License.
- `NonProjects/tgbox`: LGPL-2.1, default design/protocol reference only pending deliberate legal/integration review.

Any actual third-party code intake must record exact tag/SHA, SPDX license, file/package used, integration mode, modifications, notice requirements, security review, compatibility test and rollback path.

### architecture decisions fixed at design level

- Managed profile Durable Control Store target: PostgreSQL.
- Redis remains cache/lock/lease/coordination, not logical identity authority.
- Meili remains rebuildable derived search.
- Telegram committed data remains physical payload authority.
- Local Bot API is an official sidecar provider candidate, not a custom reimplementation.
- Control/Data Plane are logically separated but are not prematurely split into microservices; physical separation follows measured need.
- Raw Telegram IDs are hidden from normal callers; admin/recovery APIs may expose them.
- Runtime thresholds/weights/concurrency/cache sizes remain benchmark-derived and are not guessed into the design.

### Documentation Gate

```text
README_UPDATE_REQUIRED=YES
PROJECT_TREE_UPDATE_REQUIRED=YES
DESIGN_DELTA_REQUIRED=YES
SYSTEM_DOCUMENT_REQUIRED=YES
```

The turn therefore updates README, STRUCTURE, DOC_INDEX, Design Delta, complete System Design, Decision Log and WORK_REPORT, plus Notion authorities.

### state boundary

- Source implementation of this vNext design: NOT_STARTED in this design turn.
- Runtime tests: NOT_EXECUTED in this design turn.
- main merge: NO.
- deploy: NO.
- runtime switch: NO.
- current Bot/Group mutation: NONE.
- new provider resource creation: NONE.
