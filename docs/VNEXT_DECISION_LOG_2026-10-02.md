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
- `realldz/tele-drive`: GitHub license metadata null.
- `xxxsen/tgfile`: GitHub license metadata null.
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

## 2026-10-02 — Correctness/Foundation implementation started

Master instructed implementation to begin. The first implementation slice was intentionally limited to correctness primitives that can be verified without touching the current runtime, current Telegram resources, or production secrets.

### implemented source

- `src/control/operation-ledger.ts`
  - generic operation state machine;
  - canonical SHA-256 request hash;
  - idempotency scope and payload-conflict protection;
  - exact structured Telegram locator validation;
  - compare-and-set transition contract;
  - in-memory reference/test implementation only.
- `migrations/0001_vnext_operation_ledger.sql`
  - PostgreSQL `tgs_operations` table;
  - scoped unique idempotency constraint;
  - durable state/attempt/error fields;
  - structured Telegram locator columns;
  - state/recovery and locator indexes.
- `src/control/postgres-operation-ledger.ts`
  - PostgreSQL-target durable adapter behind a client-agnostic `SqlExecutor` boundary;
  - atomic insert/idempotency lookup;
  - CAS state update and lost-race detection;
  - no runtime Secret dependency.
- `src/ingest/vnext-pipeline.ts`
  - operation reserve -> route -> DELIVERING -> Telegram/provider commit -> TELEGRAM_COMMITTED -> derived index -> COMPLETED;
  - already-committed Telegram data is never resent merely because indexing failed;
  - ambiguous provider acknowledgement becomes `AMBIGUOUS_PROVIDER_ACK` and requires reconciliation rather than blind resend;
  - definite `NOT_COMMITTED` failure remains safely retryable with the same idempotency key.
- `src/ingest/hash.ts`
  - legacy-compatible log hash extracted as a Secret/config-free Pure Part.

Focused tests were added for Ledger invariants, PostgreSQL adapter contract, Telegram-first ordering, index-only recovery, ambiguous-ack no-blind-retry and safe definite non-commit retry. Existing storage tests remain in the same `npm test` gate.

### CI finding and correction

The first PR CI run #36 failed because `vnext-pipeline` initially imported `computeHash` through `receipts.ts`, which imported runtime `config.ts`; CI correctly failed without `TELEGRAM_BOT_TOKEN`. This exposed an unwanted Domain -> runtime-config dependency.

The hash was extracted to `src/ingest/hash.ts` and both Legacy receipt compatibility and vNext code were rewired to that Pure Part. No test or secret bypass was added.

Implementation source SHA `2882598210f43001c9a777416369c5bb9b6106bf` then passed GitHub Actions `TGS CI` run #39 completely.

### verification boundary

- Build: PASS.
- New Operation Ledger tests: PASS.
- PostgreSQL adapter contract tests: PASS.
- vNext ingest correctness tests: PASS.
- Existing storage tests: PASS.
- Real PostgreSQL runtime: NOT_CONNECTED.
- Migration execution: NOT_EXECUTED.
- Telegram Provider/Batcher runtime adapter: NOT_CONNECTED.
- Reconciliation worker: NOT_IMPLEMENTED at this first slice.
- `/v1` Native API: NOT_IMPLEMENTED.
- real Telegram vNext E2E: NOT_EXECUTED.

### repository state

- Draft PR #8 created: `vNext: implement durable correctness foundation`.
- PR remains OPEN / DRAFT / UNMERGED.
- main remains unchanged.
- Deploy: NONE.
- Runtime switch: NONE.
- Current Bot/Group mutation: NONE.
- New Telegram provider resources: NONE.

## 2026-10-02 — evidence-based reconciliation core implemented

Implementation continued in the same isolated vNext PR after the first correctness slice passed.

- `OperationLedger` gained a bounded, deterministic state-query contract for recovery work.
- `PostgresOperationLedger.list()` selects stale states by state set + optional `updatedBefore`, ordered by `updated_at, operation_id`, with bounded limit.
- `src/reconcile/operation-reconciler.ts` was added.
- Recovery candidates are limited to uncertain `DELIVERING` and `AMBIGUOUS_PROVIDER_ACK` operations.
- Provider evidence contract returns exactly one of `COMMITTED`, `NOT_COMMITTED`, or `UNKNOWN`.
- `COMMITTED` evidence requires an exact validated Telegram locator and moves the operation to `TELEGRAM_COMMITTED`.
- `NOT_COMMITTED` evidence moves the operation to `FAILED_RETRYABLE`.
- `UNKNOWN` evidence leaves durable state unchanged.
- Provider evidence resolver failures leave durable state unchanged.
- Concurrent worker state changes are handled as CAS races and are not overwritten.
- The core does not infer provider outcome from timeout/error strings.

Focused reconciliation tests cover committed evidence, explicit non-commit evidence, unknown evidence, resolver failure and concurrent-race behavior.

Source SHA `6ae1afd5c802548b08b16f03e50ee300cf099dd4` passed GitHub Actions `TGS CI` run #50. The GitHub Actions build job completed SUCCESS including `npm ci` and `npm test`.

Still pending by design:

- Concrete PostgreSQL driver/runtime wiring and migration execution.
- Concrete Telegram Provider Evidence Resolver.
- Reconciliation scheduler/worker loop.
- Provider/Batcher commit receipt integration.
- `/v1` API and runtime feature gate.
- real Telegram vNext E2E and benchmark.

Safety boundary remains unchanged: main merge NO, deploy NONE, runtime switch NONE, current Bot/Group mutation NONE, Secret change NONE.

## 2026-10-02 — durable routing / provisioning / placement / provider pool continuation

The new CHAT resumed only after full read of the Notion operating principle, server-core authority, TGserver handoff authority, parent vNext authority, and exact GitHub PR/HEAD/CI state. Work continued on the same isolated Branch and Draft PR #8.

### real PostgreSQL verification and crash-safe Topic provisioning

Source commit `791ef50db52351501bc551b2b039ffb370a93fcf` added:

- CI-only ephemeral PostgreSQL 16 service and real SQL integration gate;
- real routing-registry verification for resolve/reserve/replay/competing reservation/activation/seal/thread mismatch;
- `migrations/0004_vnext_topic_provision_attempts.sql`;
- `TopicProvisioningJournal` + PostgreSQL adapter;
- `TopicProvisioner`.

Topic create safety is fixed as follows:

- Create intent and Provider/Bot/Chat/Topic target are persisted before Telegram side effect.
- Existing `REQUESTED` with unknown outcome cannot acquire a second create claim.
- Only explicit `NOT_COMMITTED` can be reopened for one create retry owner.
- Telegram creation success persists exact thread ID before generation activation.
- If activation fails after thread ID is durable, retry is activation-only and does not recreate the topic.
- Ambiguous outcome remains reconciliation/operator-evidence territory rather than guessed resend.

GitHub Actions `TGS CI` run #77 completed SUCCESS including `npm ci`, all Unit/Regression tests and real PostgreSQL integration.

### measured Group Placement

Source commit `6aa9d26a488c590e7f0c8c078fa7a83d3bc8243c` added `src/routing/group-placement.ts`.

- hard exclusion uses explicit provider health, bot health, write permission, cooldown and measurement presence;
- missing measurement is fail-closed rather than pressure zero;
- pressure score is injected by caller;
- no production weight/threshold is guessed into Source;
- equal score is resolved deterministically by `shard_key`, then `group_id`.

`TGS CI` run #78 completed SUCCESS and re-ran the real PostgreSQL gate.

### durable Provider/Bot Pool registry

Source commit `ab6b48d7fc98e936082c228ed98377c774d01501` added:

- `migrations/0005_vnext_provider_bot_registry.sql`;
- Provider Registry with `HOSTED_BOT_API` / `LOCAL_BOT_API` mode;
- versioned capability facts with revision CAS;
- Provider/Bot lifecycle activation gates;
- Bot Slot registry with opaque `credential_ref` only;
- Group↔Bot Slot assignment;
- cooldown / last healthy / error evidence;
- eligible Bot lookup that excludes inactive/cooldown resources.

Raw Telegram Bot Token is not persisted by this registry. Existing `tgs_groups.provider_id` / `bot_slot_id` fields remain untouched for compatibility; the new pool is not silently made runtime authority.

`TGS CI` run #79 completed SUCCESS including real PostgreSQL Provider/Bot assignment/cooldown integration.

### isolated vNext Runtime Gate foundation

Source commit `e6273fd3270a2293cb4a23fb191212511d558893` added `src/runtime/vnext-runtime.ts`.

- default state is disabled;
- only explicit `TGS_VNEXT_RUNTIME_ENABLED=1` + `TGS_VNEXT_RUNTIME_PROFILE=isolated` is currently accepted;
- disabled mode never invokes the component factory and therefore does not touch PostgreSQL, Telegram, Meili, Credential material or worker timers;
- enabled runtime has explicit start/stop/readiness/ingest lifecycle;
- Legacy `src/api/server.ts` and `/ingest` remain unchanged.

`TGS CI` run #80 completed SUCCESS including `npm ci`, Unit/Regression tests and real PostgreSQL integration.

### current boundary after this continuation

Implemented/tested:

- real PostgreSQL CI semantics for durable registry slices;
- crash-safe Topic provisioning journal/core;
- measured Group Placement core;
- durable Provider/Bot capability + assignment registry;
- default-off isolated Runtime Gate foundation.

Still not completed:

- production PostgreSQL client/connection pool;
- production migration execution and rollback rehearsal;
- Provider/Bot Pool runtime scheduler/dispatch;
- concrete Hosted/Local provider selection and real Topic creator/evidence wiring;
- `/v1` Native/Data/Control/Admin HTTP API;
- real isolated Telegram vNext E2E;
- benchmark-derived runtime weights/thresholds;
- Object/Manifest v2, replication/cache, S3/WebDAV, security/release/handover/cutover.

Safety state remains: main merge NO, deploy NO, runtime switch NO, current Bot/Group mutation NONE, new Telegram resource creation NONE, Secret change NONE.

## 2026-10-02 23:xx JST — vNext Telegram bootstrap verified / durable Group Catalog

- Master-side read-only Telegram verification completed: 7/7 Forum Groups and 14/14 Bot×Group bindings passed title/forum/admin/manage-topics/delete checks. Telegram mutation was NONE.
- Bot identities were verified as `@TGS_VN_BOT_A_bot` / ID `8801764661` and `@TGS_VN_BOT_B_bot` / ID `8199241049`; raw Bot Tokens remain outside Git/DB/Notion.
- Stable logical Group identity is now `group_key`; PostgreSQL `group_id` remains UUID. `TEST_ONLY` is treated as a usage policy, not a durable lifecycle state.
- `migrations/0006_vnext_group_catalog.sql` and `PostgresGroupCatalog` implement unique `group_key` / Telegram `chat_id`, idempotent Pool/Group registration, explicit activation and direct-ACTIVE registration rejection.
- Source commit `cbba4f8be6f43fa81519a5726526d353f2daf5bd` passed `TGS CI` run #97 including real PostgreSQL integration. Bootstrap documentation commit `f2e09709b4aad325b22f0c4b1b25a445a2b9ef8e` passed run #98.
- The seven verified Telegram Groups are not yet populated or activated in a production Control Store. Production PostgreSQL driver/migration execution, route activation, real Telegram send E2E and benchmark remain pending.
- Safety boundary: main merge NO / deploy NO / runtime switch NO / production migration NO / route activation NO / current main Bot/Group mutation NONE.
