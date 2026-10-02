# TGS vNext — Public Reference Survey

Status: DRAFT / public prior-art and architecture survey
Date: 2026-10-02 JST
Branch: `feat/tgserver-vnext-capability-20261002`

## 1. Purpose

TGserverの既存能力を維持・強化し、TelegramとServer双方の能力を最大限利用する汎用API基盤へ発展させるため、公開GitHub上のTelegram-backed storage / delivery / S3 / WebDAV / encryption / recovery / multi-account / streaming実装を調査する。

この文書は機能採用の根拠資料であり、他RepositoryのCodeをそのまま移植する指示ではない。License不明・非互換LicenseのCodeは参照思想に留める。

### 境界

- 特定Consumer固有のBusiness Logicは対象外。
- Telegramを「無制限・SLA付きStorage」とは表現しない。
- Telegram API制約、Flood Wait、Account/Bot失効、Message削除等の外部リスクを隠さない。
- API商品として販売する価値は「無料Storage」ではなく、Routing / Protocol compatibility / Reliability / Search / Recovery / Observability / Security / Operational automationに置く。

## 2. Strong public references

### 2.1 tgdrive/teldrive

Repository: https://github.com/tgdrive/teldrive
Snapshot 2026-10-02: 約3,093 stars / 455 forks / Go / active.

Confirmed characteristics:

- Telegram file organization / drive abstraction
- Goによる高性能実装
- Rclone compatibility
- DB側のfilename search / browsing index最適化
- performance test assets
- Telegram API limit abuseを明示的に警告

Relevant lesson:

1. Telegram固有APIを利用者に直接見せず、Drive/Object abstractionを提供する。
2. 外部標準Clientとの互換性は採用障壁を大きく下げる。
3. Search/listingはTelegram走査ではなくMetadata DBを最適化する。
4. Telegram limitは隠さず、Server側で利用量と並列数を制御する。

### 2.2 aahl/tgnas

Repository: https://github.com/aahl/tgnas
Snapshot 2026-10-02: 約170 stars / 27 forks / Go / active 2026.

Confirmed characteristics:

- S3-compatible gateway
- WebDAV gateway
- Telegram payload + local SQLite metadata
- AWS SigV4
- Presigned object URL
- CORS / trusted proxy handling
- public-read bucket mode
- WebDAV GET/HEAD/PUT/DELETE/MKCOL/COPY/MOVE
- same-bucket COPY/MOVEはmetadata-only
- read-only metadata CLI

Important architecture pattern:

- Protocol layerとTelegram storage layerを分離する。
- S3/WebDAVがTelegram detailを知らない。
- Telegram transportがS3 semanticsを知らない。
- Store orchestration interfaceを境界にする。

TGserver relevance:

- CoreをTelegram generic serviceとして保ちつつ、S3/WebDAV等をAdapterとして追加できる。
- Protocol AdapterをCoreへ埋め込まず、同じObject/Locator contractを利用させる設計が有効。

### 2.3 mostafa-binesh/TelegramS3

Repository: https://github.com/mostafa-binesh/TelegramS3
Snapshot 2026-10-02: Rust / created 2026-08-29 / pushed 2026-10-01.

Confirmed characteristics:

- S3-compatible server
- chunked / checksummed / journaled / encrypted-at-rest object format
- local metadata + operation journal + Telegram payload
- crash-safe staging and atomic object visibility
- background reconciliation
- immutable chunks + canonical manifest
- SHA-256 verification
- ChaCha20-Poly1305 envelope encryption
- bounded-memory streaming
- Range reads
- detailed stage timing telemetry
- CLI doctor/index/repair/gc
- multi Telegram account pool
- physical replication
- round-robin reads
- replica failover
- integrity verifier
- damaged replica repair from verified alternate
- durable re-chunk maintenance queue
- tombstone-first asynchronous delete cleanup
- every Telegram send has durable attempt token/outcome
- ambiguous timeout/restart acknowledgement is reconciled before retry
- local metadata can be rebuilt from remote manifests

Most important TGserver lessons:

1. `HTTP accepted`と`Telegram durable commit`を分離して状態管理する。
2. Timeout時に「失敗した」と即断しない。Telegramへ実際に送信済みかもしれない曖昧状態をReconciliation対象にする。
3. Deleteは先に論理Tombstoneを確定し、物理DeleteはDurable Workerで行う。
4. Integrity verifierを通常運用に組み込む。
5. Replicaを持つ場合、正常Replicaから壊れた物理実体を修復できる。
6. Startup時に全Recoveryを同期実行してAPI起動を止めず、listenerとbackground recoveryを分離する。

### 2.4 hoangvu12/telegram-s3

Repository: https://github.com/hoangvu12/telegram-s3
Snapshot 2026-10-02: Go / active 2026.

Confirmed characteristics:

- MTProto-only Telegram backend (`gotd/td`)
- S3 bucket/object CRUD
- Range reads with parallel prefetch
- multipart upload
- large logical objects via chunks
- SigV4
- SQLite WAL reader/writer split
- per-bot session multiplexing
- multi-bot round-robin upload/read
- MTProto file reference expiry refresh
- health endpoint

Repository itself credits patterns from teldrive:

- gotd session pool
- parallel prefetch reader
- multi-bot round-robin
- transient retry/recovery middleware
- 100-message batch delete
- upload size verification round trip

Important TGserver lessons:

1. Parallel prefetch can improve Range/download throughput while preserving ordered delivery.
2. Multi-bot/session pool is a real public pattern for throughput distribution.
3. MTProto file reference lifecycle requires explicit refresh handling.
4. Hosted Bot API / Local Bot API / MTProto should be treated as different Providers, not one implicit Telegram transport.

License note: Repository currently declares no license. Design concepts may be studied; Code reuse must not be assumed permitted.

### 2.5 realldz/tele-drive

Repository: https://github.com/realldz/tele-drive
Snapshot 2026-10-02: TypeScript + Go / pushed 2026-09-10.

Confirmed characteristics:

- Control Plane: NestJS + PostgreSQL + Redis
- Data Plane: Go binary transfer/S3/ZIP/streaming
- gRPC bidirectional mTLS between planes
- Local Telegram Bot API
- multi-bot parallel upload
- S3-compatible API
- AES-based chunk encryption
- horizontal data-plane scaling to multiple hosts
- Redis shared state/events for chunked uploads
- per-user concurrent upload admission with HTTP 429/retryAfter

Important TGserver lessons:

1. Binary I/O and metadata/control traffic have different scaling properties.
2. High-throughput API商品化ではControl PlaneとData Planeを分離できるArchitectureが有効。
3. Plane間通信は認証・mTLS・private network前提にする。
4. Data Planeを水平増設できるようState authorityをProcess localに閉じない。

### 2.6 aahl/tgnas / xxxsen/tgfile family

Repository: https://github.com/xxxsen/tgfile
Snapshot 2026-10-02: Go / pushed 2026-07-27.

Confirmed characteristics:

- Telegram chunk storage
- SQLite file/chunk/path/S3 metadata
- S3
- WebDAV
- direct file links
- backup API
- protocol-scoped permissions
- private / public-read bucket ACL
- multipart uploads
- admin plane
- logical import/export
- L1 memory cache + persistent L2 file cache
- cache isolation/locking and safe cold-cache behavior
- strict config/schema migration validation

Important TGserver lessons:

1. API surfaceごとのpermission scopeは汎用API販売に有効。
2. L1/L2 cacheをAuthorityから明確に分離すれば、破損時に自動失効してBackendへ戻せる。
3. Backup/export/importはDisaster RecoveryとCustomer migrationに価値がある。
4. Configuration validationを起動前に副作用なしで行える設計は商用運用に有用。

### 2.7 golang-design/tgstore

Repository: https://github.com/golang-design/tgstore
Snapshot 2026-10-02: 約104 stars / 28 forks / MIT / Go. Last push 2021.

Confirmed characteristics:

- encrypted Telegram-backed object storage
- very small SDK abstraction: New / Upload / Download
- logical large object splitting
- concurrency oriented transfer

Important lesson:

- Low-level SDKとしては、Telegram詳細を隠した極小Object APIが使いやすい。
- REST/S3だけでなくSDK clientの価値もある。

### 2.8 NonProjects/tgbox

Repository: https://github.com/NonProjects/tgbox
Snapshot 2026-10-02: 約40 stars / LGPL-2.1 / Python / pushed 2026-09-27.

Confirmed characteristics:

- encrypted cloud storage protocol over Telegram Client API
- RemoteBox = encrypted remote payload
- LocalBox = local cached metadata
- secure Box/File sharing model
- user-authenticated Telegram client

Important lesson:

- Remote durable objectとLocal metadata/cacheの役割分離は強い。
- encryption/share protocolをStorage transportから独立させるべき。

### 2.9 gps949/tg-s3

Repository: https://github.com/gps949/tg-s3
Snapshot 2026-10-02: 約106 stars / 37 forks / TypeScript / 2026.

Confirmed repository positioning:

- Telegram-backed S3-compatible storage
- Cloudflare Workers based serverless surface

Public implementation/documentation review shows use of edge/serverless metadata/control patterns and S3 compatibility. This project is especially useful as evidence that Telegram-backed storage can be exposed through a standard API even when the control plane is not colocated with the payload transport.

### 2.10 official tdlib/telegram-bot-api

Repository: https://github.com/tdlib/telegram-bot-api
Snapshot 2026-10-02: 約4,475 stars / 913 forks / C++ / official Telegram Bot API server.

TGserver lesson:

- Local Bot API Serverは再実装せず公式ServerをProvider dependencyとして扱う。
- TGserverはTransport orchestration / reliability / routing / API abstractionへ集中する。

## 3. Adjacent architecture references

### 3.1 Apache OpenDAL

Repository: https://github.com/apache/opendal
Snapshot 2026-10-02: 約5,398 stars / 828 forks / Apache-2.0 / Rust.

Confirmed design:

- `One Layer, All Storage`
- common Operator abstraction
- service adapters
- reusable layers for retry, timeout, logging, tracing, metrics, throttling, concurrency, cache, routing
- capability differences across storage services are hidden behind common interfaces without pretending every backend supports every operation

TGserver lesson:

- Provider + Capability modelを中心に置く。
- Retry/Timeout/Metrics/Throttle等をTelegram Provider codeへ散らさずcomposable middleware/layerにする。
- Unsupported capabilityをfake emulationせずCapability reportで明示する。

### 3.2 MinIO / Garage

Repositories:
- https://github.com/minio/minio
- https://github.com/deuxfleurs-org/garage

Both are S3-compatible object-store references. They are not Telegram backends, but they demonstrate that standard S3 API compatibility is the strongest integration surface for existing tooling.

License warning:

- MinIO current public repository is AGPL-3.0 and archived as of the 2026-10-02 GitHub snapshot.
- Garage is AGPL-3.0.
- Treat these as architecture/API behavior references, not code sources for a proprietary TGserver product.

## 4. Patterns repeatedly validated by public implementations

The following patterns appear independently across multiple repositories and are therefore stronger candidates than single-project inventions.

### A. Standard API over Telegram-specific backend

Repeated in:
- Teldrive
- TgNAS
- TelegramS3
- telegram-s3
- tgfile
- tele-drive

Conclusion:

TGserver commercial API should not require customers to understand Telegram `chat_id`, `message_id`, `file_id`, topics or Flood Wait. Those remain provider-level details. Public data-plane protocols should use stable object/event/search semantics.

### B. S3 compatibility

Repeated heavily across modern projects.

Conclusion:

S3 adapter should be a first-class optional protocol surface because it immediately enables:

- AWS SDKs
- aws-cli
- s3cmd
- rclone
- backup tools
- application frameworks

Do not replace TGserver native API with S3. Expose both:

1. TGserver Native API = full TGserver capabilities.
2. S3 compatibility = ecosystem adapter.

### C. Local durable metadata/control plane

Repeated in TelegramS3, TgNAS, tgfile, teldrive, tele-drive.

Conclusion:

Telegram alone cannot be transaction/query authority for a production API. TGserver needs durable local/server-side control state for:

- delivery ledger
- idempotency
- object/event lifecycle
- registry
- migration state
- reconciliation checkpoints
- access control metadata

Redis remains cache/coordination, not sole durable authority.

### D. Manifest + chunks + integrity

Repeated in TGserver current, TelegramS3, tgfile, telegram-s3, tgstore.

Conclusion:

Keep manifest abstraction even when Local Bot API permits direct 2GB objects. Direct object and chunked object should be two transport layouts under one logical object contract.

### E. Parallel read/prefetch

Repeated in teldrive-derived projects and telegram-s3.

Conclusion:

Ordered parallel prefetch should be benchmarked for Range and sequential downloads. It is an optimization layer, not a correctness requirement.

### F. Multi-bot/account pools

Repeated in teldrive/telegram-s3/TelegramS3/tele-drive.

Conclusion:

Bot/account/session pool should be a generic Provider resource pool with:

- health
- eligibility
- rate budget
- weighted/round-robin selection
- cooldown
- replica/read preference
- identity-safe cleanup

### G. Journal / ledger / reconciliation

Strongest in TelegramS3; current TGserver already has partial receipt/idempotency foundations.

Conclusion:

This is a commercial-grade differentiator and should be P0.

### H. Cache as disposable acceleration

Repeated in tgfile and broader storage systems.

Conclusion:

L1 memory + optional L2 disk cache can reduce Telegram reads, but cache never becomes authority. Corrupt/missing cache should invalidate and refetch automatically.

### I. Control Plane / Data Plane split

Explicit in tele-drive; implicit in S3 gateways with separate metadata/transport modules.

Conclusion:

TGserver should define this boundary in vNext even if the first deployment remains one process/container. It allows future horizontal scaling without a rewrite.

## 5. Commercial generic API product direction

TGserver should be positioned as a **Telegram-backed Durable Delivery / Object / Search Gateway**, not as “unlimited free Telegram storage”.

### 5.1 Native API surfaces

Candidate stable surfaces:

#### Event / Log API

- `POST /v1/events`
- `POST /v1/events/bulk`
- `GET/POST /v1/search`
- delivery state query
- idempotency key
- structured tags/metadata
- severity/class/namespace routing

#### Object API

- PUT/GET/HEAD/DELETE logical object
- multipart upload
- byte-range download
- copy/move semantics where possible
- metadata/tags
- checksum
- locator lookup
- optional presigned access token/URL

#### Routing / Storage API

- namespace
- pool
- group
- topic generation
- route class
- seal/rotate/provision
- generic locator verification

#### Operations API

- `/live`
- `/ready`
- `/health`
- `/capabilities`
- `/metrics`
- delivery/retry/DLQ inspection
- reconcile
- verify integrity
- reindex
- replay
- migration/rotation jobs

### 5.2 Protocol adapters

Optional adapters over the same core:

- S3
- WebDAV
- SDKs
- webhook/event ingest

Adapters must not own Telegram transport state.

### 5.3 Generic multi-tenancy required for API sale

This is TGserver service-level responsibility, not Consumer Business Logic.

Needed primitives:

- tenant/account ID
- API key/service credential
- scoped permissions
- namespace isolation
- per-tenant rate/admission controls
- usage metering
- audit log
- key rotation/revocation

Usage meter records facts such as:

- request count
- ingress/egress bytes
- logical stored bytes
- Telegram API operations
- search operations
- queue/retry workload

Billing/pricing rules should remain an external commercial control-plane adapter. TGserver exposes trustworthy usage facts; it does not embed arbitrary product pricing logic in core.

### 5.4 Deployment/product modes

Candidate generic modes:

1. Self-hosted TGserver
2. BYO Telegram credentials/chat/account
3. Managed TGserver control plane + customer-owned Telegram backend
4. Fully managed provider pool only after Telegram policy/abuse/rate/credential isolation is proven operationally safe

BYO Telegram is the safest initial commercial model because backend ownership/risk is explicit and isolated.

## 6. New generic capabilities justified by the survey

In addition to the previous vNext list, public prior art justifies adding the following candidates for design review.

### P0 candidates

1. Native API versioning (`/v1`) and compatibility policy.
2. Generic tenant/API-key/scoped authorization model.
3. Durable metadata/control store abstraction (SQLite for single-node; PostgreSQL-capable for scaled deployment).
4. Transactional visibility contract: partial Telegram uploads are never visible as committed objects/events.
5. Ambiguous-send reconciliation state instead of blind retry.
6. Tombstone-first durable delete lifecycle.
7. Provider resource pool abstraction for multiple bots/accounts/sessions.
8. API-level idempotency across event/object mutations.
9. Usage metering ledger separate from billing.
10. Config schema validation + migration checks before runtime mutation.

### P1 candidates

11. S3 compatibility adapter.
12. WebDAV adapter.
13. Presigned/signed temporary object access.
14. Parallel prefetch/range streaming.
15. L1 memory + optional L2 disk cache.
16. Metadata-only logical COPY/MOVE when payload bytes do not need relocation.
17. Optional physical replication.
18. Replica read failover.
19. Integrity verifier + self-heal from healthy replica.
20. Re-chunk/repack durable maintenance jobs.
21. Import/export and DR snapshot tooling.
22. CLI `doctor`, `verify`, `repair`, `reindex`, `gc --dry-run`.
23. Separate control/data worker lanes and future horizontal Data Plane scaling.
24. Structured tag/index model independent of Telegram UI hashtags/member tags.
25. Optional operator-facing Telegram Human Navigation adapter: hashtags/member tags/rich messages/buttons.

### P2 candidates

26. SDKs for Node/Python/Go after API contract stabilizes.
27. Event/webhook completion callbacks.
28. Optional edge/CDN cache adapter.
29. Customer-managed encryption key / envelope-key adapter.
30. Provider migration jobs between Hosted Bot API / Local Bot API / MTProto layouts where safe.

## 7. Differentiation opportunity for TGserver

No reviewed public project combines all of the following in one generic service:

- structured log/event ingest
- full-text derived search
- deterministic project/class routing
- Telegram forum-topic management
- generic object storage
- Hosted Bot API + Local Bot API capability switching
- multi-group/topic generation scheduler
- durable delivery ledger
- idempotency and ambiguous-send reconciliation
- S3/WebDAV/native API adapters
- human-visible Telegram navigation
- reconciliation/audit
- generic API multi-tenancy and usage metering

Individual public projects cover subsets. TGserver already owns several pieces that storage-only projects do not: log/event ingestion, classification/routing, batch delivery, Meili search and topic organization. The strongest vNext path is to preserve those abilities and add production object-gateway reliability rather than turning TGserver into another Telegram Drive clone.

## 8. Anti-patterns to reject

1. Advertising “unlimited free storage” as a durability guarantee.
2. Treating Telegram as a transactional/search database.
3. Retrying ambiguous sends without reconciliation, causing duplicates.
4. Using only Redis as durable metadata authority.
5. One global Telegram rate limiter for all chats/providers.
6. Coupling S3/WebDAV semantics directly into Telegram transport.
7. Hiding Flood Wait/rate limits until failure.
8. Exposing Telegram credentials or raw locators unnecessarily to API customers.
9. Whole-file buffering in RAM.
10. Mixing cache state with durable authority.
11. Copying code from no-license/AGPL/LGPL projects into a proprietary product without license review.

## 9. Research result

Public prior art strongly validates the core direction:

`standard API -> durable control state -> provider abstraction -> Telegram -> reconciliation/search/ops`

The highest-value TGserver commercial differentiation is not raw file upload. It is a reliable generic layer that converts Telegram's useful primitives into predictable APIs with explicit commit state, searchability, recovery, throttling, observability and protocol compatibility.

## 10. Status

- Public GitHub Telegram-backed storage survey: COMPLETE for primary architecture families
- Adjacent generic storage abstraction survey: COMPLETE baseline
- Commercial native API feature selection: PENDING MASTER REVIEW
- vNext final architecture: PENDING
- runtime implementation: NOT STARTED
- main merge: NO
- deploy/runtime switch: NO
