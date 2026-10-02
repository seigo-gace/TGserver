# TGS vNext — Commercial Generic API Baseline

Status: DRAFT / feature selection pending
Date: 2026-10-02 JST
Branch: `feat/tgserver-vnext-capability-20261002`

## 1. Goal

TGserverを、Telegram固有機能とServer側のDurable Control能力を組み合わせた汎用API製品として成立させる。

販売価値は、定額サブスクリプションで利用できる無制限Storageと、以下の汎用Infrastructure能力の組み合わせに置く。

- monthly / annual flat-rate subscription
- unlimited storage product contract
- stable API
- deterministic routing
- durable commit state
- reliability / retry / reconciliation
- object/file transport
- log/event transport
- search
- protocol compatibility
- security
- observability
- operational automation

Telegram APIやTelegram自体のSLAをTGserver自身の保証として誤認させない。無制限StorageのProduct Contractと、Telegramという外部Providerの技術的制約・障害可能性は別レイヤーとして扱う。

## 2. Product boundary

### TGserver core owns

- API admission
- tenant/credential authorization primitives
- namespace isolation
- event/object routing
- provider selection
- rate scheduling/backpressure
- Telegram delivery
- durable delivery/object state
- structured locator
- integrity state
- search indexing
- reconciliation
- retry/DLQ
- lifecycle jobs
- operational usage telemetry
- health/capability/metrics APIs

### TGserver core does not own

- downstream Consumer business model
- arbitrary end-user product schema
- payment collection / subscription settlement
- consumer workflow semantics
- AI semantic decision making

TGserver commercial profile itself may expose the flat-rate monthly/annual subscription entitlement as an external control-plane fact, but per-byte or per-request billing is not the product model.

## 3. API layers

### 3.1 Native API

The Native API is the canonical TGserver contract and exposes capabilities that cannot be represented fully through S3/WebDAV.

Candidate resources:

- `/v1/events`
- `/v1/objects`
- `/v1/search`
- `/v1/deliveries`
- `/v1/locators`
- `/v1/routes`
- `/v1/jobs`
- `/v1/capabilities`
- `/v1/health`
- `/v1/metrics`

### 3.2 Compatibility adapters

Adapters translate external protocols to Native Core contracts.

- S3
- WebDAV
- future SDK bindings
- webhook/event client

Adapters never become authority for Telegram state.

## 4. Identity and tenancy

Commercial generic API requires a service-level tenancy model.

Candidate hierarchy:

`tenant -> namespace -> route/object/event`

Credential types:

- service API key
- scoped token
- optional signed request credential

Required properties:

- credential ID
- secret verifier/hash, never plaintext persistence
- tenant ID
- scopes
- created/rotated/revoked timestamps
- optional network restrictions
- audit correlation ID

Authorization is capability/scoped rather than Consumer-specific roles.

Example scopes:

- `event:write`
- `event:read`
- `object:write`
- `object:read`
- `object:delete`
- `search:read`
- `route:admin`
- `reconcile:admin`

## 5. Durable operation model

Mutating requests accept an idempotency key.

Candidate generic state model:

`RECEIVED -> VALIDATED -> QUEUED -> PROVIDER_PENDING -> PROVIDER_COMMITTED -> INDEX_PENDING -> COMMITTED`

Additional states:

- `AMBIGUOUS_PROVIDER_ACK`
- `RETRY_WAIT`
- `QUARANTINED`
- `DELETE_TOMBSTONED`
- `CLEANUP_PENDING`
- `DEAD_LETTER`

Rules:

1. API success semantics must distinguish accepted/committed.
2. Ambiguous Telegram acknowledgement is reconciled before destructive retry.
3. Index failure never changes a provider durable commit into failure.
4. Partial object upload is not visible as a committed object.
5. Delete becomes logically effective before asynchronous physical cleanup.

## 6. Provider model

Candidate providers:

- Telegram Hosted Bot API
- Telegram Local Bot API
- optional MTProto provider

Provider reports runtime capabilities rather than being selected by hardcoded assumptions.

Capability examples:

- max direct upload bytes
- max direct download bytes
- range-read support at provider layer
- batch-delete support
- message-copy support
- forum-topic controls
- local-path upload support
- webhook capability
- account/bot identity
- health

Core chooses direct/chunked/parallel/fallback behavior from capability data and policy.

## 7. Routing and pool model

Generic routing hierarchy:

`provider pool -> bot/account slot -> chat/group -> topic generation -> message/object`

Structured locator minimum:

- provider ID
- account/bot slot ID
- chat ID
- message ID

Optional:

- message thread/topic ID
- Telegram file ID
- Telegram file unique ID
- generation
- manifest version

No public customer contract depends on raw Telegram locator unless explicitly requested by an admin/debug endpoint.

## 8. Scheduler

Hierarchical scheduling dimensions:

1. provider/global budget
2. bot/account budget
3. chat/group budget
4. operation class
5. priority
6. tenant fairness
7. Telegram `retry_after` feedback

Required behavior:

- one destination cooldown does not unnecessarily block unrelated destinations
- queue age prevents starvation
- control/recovery operations can reserve limited priority capacity
- predicted queue drain time participates in admission/backpressure

## 9. Object transport

One logical object can have multiple physical layouts.

### Direct layout

Use when provider capability supports the size and operation safely.

### Chunked layout

Use when direct transport is unsupported or policy selects chunks.

Manifest fields should include at least:

- schema version
- object ID/version
- logical bytes
- whole-object checksum
- per-chunk checksum
- ordered chunk locator list
- encryption descriptor
- creation/commit state

Streaming is mandatory; whole-object RAM buffering is not allowed.

## 10. Reliability and reconciliation

Reconciliation engine compares:

- durable operation ledger
- locator registry
- Telegram provider evidence
- object/event manifest
- derived Meili index

Candidate repair actions:

- resume incomplete delivery
- resolve ambiguous acknowledgement
- rebuild missing index record
- remove ghost index record
- quarantine invalid locator
- retry cleanup
- repair missing/corrupt replica from verified alternate
- rebuild local metadata from manifest where format permits

All destructive repair actions require evidence and idempotency.

## 11. Search

Search planes:

1. Exact locator/ID lookup
2. Structured metadata filters
3. Full-text derived search
4. Human Telegram navigation adapter

Meili remains rebuildable derived search index.

Generic searchable metadata candidate fields:

- tenant
- namespace
- type/class
- tags
- timestamp
- severity
- checksum
- logical object/event ID
- provider pool
- commit state

Telegram hashtags/member tags are human-navigation aids, not search authority.

## 12. Security

Baseline candidates:

- TLS at edge
- API key hashing/rotation
- scoped authorization
- audit correlation
- secret redaction
- optional envelope encryption at rest
- key IDs instead of secret material in manifests
- constant-time credential verification
- local/provider credentials isolated from customer-facing APIs
- admin endpoints separately scoped
- request/body size limits
- SSRF/path traversal protections on adapters

Encryption algorithm and key-management profile remain a dedicated design decision; do not lock an algorithm solely from reference projects.

## 13. Operational usage telemetry

The commercial storage product is monthly/annual flat-rate and unlimited. Therefore these counters are not billing meters and must not be used to convert storage bytes, requests, transfers, or searches into customer charges.

Telemetry exists for safety, capacity planning, abuse/anomaly detection, performance tuning, Telegram external-limit protection, fairness, incident response and infrastructure expansion.

Candidate counters:

- request count
- accepted/committed/failed operations
- ingress bytes
- egress bytes
- logical stored bytes
- provider upload/download bytes
- Telegram API calls/messages
- search queries
- index documents
- retry/flood-wait time
- reconciliation work
- cache hit/miss
- per-tenant queue share
- per-group/topic growth
- provider/account health and saturation

A separate subscription system only needs entitlement state such as active/inactive, monthly/annual term and service tier. It does not calculate usage-based storage charges.

## 14. Unlimited-storage capacity model

Unlimited is a customer-facing product contract, not an instruction to ignore physical/provider limits.

TGserver therefore must scale capacity internally without exposing fixed customer storage quotas as the normal product limit. Required mechanisms include:

- automatic multi-group expansion
- multi-topic generations and rotation
- provider/account pool expansion
- hot/cold placement policies that remain product-transparent
- backpressure for transient provider saturation rather than permanent customer capacity rejection
- capacity forecasts based on actual stored bytes, message counts, queue depth and provider health
- automated rebalancing/migration where evidence-safe
- tenant fairness so one workload cannot indefinitely starve others
- abuse/anomaly controls separated from ordinary capacity enforcement

Operational limits that protect service integrity may exist, but they are not sold as storage quotas and must be documented separately from the unlimited storage entitlement.

## 15. Performance model

Candidate acceleration layers:

- batching for log/event text
- direct file reuse where Telegram `file_id`/copy primitives permit
- batch delete
- parallel chunk prefetch
- multi-bot/account resource pools
- multi-group pool
- topic generations
- L1 memory cache
- optional L2 disk cache
- optional edge cache adapter
- metadata DB indexes
- separate worker lanes

Every acceleration must preserve correctness if disabled.

## 16. Control Plane / Data Plane

Even if first implementation stays in one deployment unit, contracts should allow later separation.

Control Plane:

- auth/tenant
- routing registry
- operation ledger
- metadata
- search control
- reconciliation scheduling
- policy/config

Data Plane:

- payload streaming
- Telegram upload/download
- chunking
- encryption/decryption
- range reads
- cache

The plane boundary must use authenticated service-to-service contracts if physically split.

## 17. Commercial delivery modes

### Self-hosted

Customer runs TGserver and owns Telegram credentials/storage peers.

### Managed software + BYO Telegram

TGserver infrastructure is managed while Telegram identity/chat ownership remains customer-controlled.

### Fully managed unlimited-storage subscription

Provider operates the TGserver and Telegram provider/group/account pools. Customer entitlement is flat-rate monthly or annual with unlimited storage as the product contract.

This mode requires operational capacity expansion, abuse/anomaly controls, tenant isolation, provider health management, recovery, monitoring and documented external Telegram constraints. These safeguards protect service integrity; they are not a hidden per-byte billing model.

## 18. Compatibility promises

TGserver must publish explicit compatibility instead of pretending all providers are equivalent.

- API version
- provider capability matrix
- supported S3 operations
- supported WebDAV methods
- max tested object sizes
- consistency semantics
- known Telegram external limits
- deprecation policy

## 19. Product claims and wording

The commercial storage offer is intentionally sold as unlimited storage on monthly/annual flat-rate plans.

The documentation must still distinguish that commercial entitlement from external Telegram technical facts. Do not claim:

- Telegram itself provides a TGserver-owned SLA
- zero-risk permanent archive
- impossible-to-fail transactional semantics
- that external Telegram limits do not exist

TGserver can sell:

- unlimited flat-rate storage subscription
- Telegram-backed delivery/object/search gateway
- self-hostable or managed orchestration layer
- protocol-compatible API
- reliability and recovery control plane
- operational automation around Telegram primitives

## 20. Current status

- Architecture baseline: DRAFT
- Public reference survey: COMPLETE baseline
- Commercial API baseline: DRAFT
- Commercial storage model: flat-rate monthly/annual + unlimited storage FIXED
- Usage telemetry: operational only, not usage billing FIXED
- Feature selection: PENDING MASTER REVIEW
- implementation: NOT STARTED
- main change: NONE
- deploy/runtime switch: NONE
