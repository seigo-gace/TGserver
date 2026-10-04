# TGS vNext — Telegram Capability Audit

Status: DRAFT / Research baseline
Date: 2026-10-02 JST
Target branch: `feat/tgserver-vnext-capability-20261002`
Base main: `499d8077612a6acb6c34917f69ecb0ba77b5a2fe`

## 1. Scope

この文書は、TGserverを特定Consumerに依存しない汎用基盤として強化するため、2026-10-02時点のTelegram公式仕様とTGserver current mainの差分を整理する。

- 現行mainのRuntimeを変更しない。
- Telegram公式仕様を一次根拠にする。
- Bot API、Local Bot API、MTProto APIを混同しない。
- 未実装Capabilityを実装済みとして扱わない。
- 特定Product固有のBusiness LogicをTGserverへ持ち込まない。

## 2. Current TGserver baseline

現行TGserverは、以下を既に持つ。

- HTTP ingest / bulk ingest / search
- sanitize / classify / route / batch / dedup receipt
- Telegram topic delivery
- Meilisearch index
- Redis
- Telegram 429 `retry_after` retry
- Forum topic creation
- document upload / download / delete
- chunk manifest based file transport
- chunk upload failure rollback
- restart-safe deletion state
- message_id / file_id retention
- static storage registry and topic state

Current source observations:

- `src/telegram/client.ts` uses hosted Bot API client surface and returns `message_id` and `file_id`.
- `src/telegram/ratelimiter.ts` uses one token bucket for all Telegram calls.
- `src/ingest/pipeline.ts` currently indexes Meili before Telegram and performs Telegram delivery fire-and-forget.
- `docs/SPEC_v1.5.md` and `docs/DESIGN_DECISIONS.md` define the opposite invariant: Telegram First, Meili Second.
- Therefore current code and current design authority are inconsistent and vNext must resolve this before feature expansion.

## 3. Telegram Bot API latest baseline

### 3.1 Latest Bot API

2026-10-02時点のTelegram公式Bot API changelog上の最新は Bot API 10.3（2026-08-24）。

Bot API 10.1-10.3でRich Messagesが大幅拡張され、10.2ではEphemeral MessagesとCommunitiesの初期対応、10.3ではRichMessageButton、RichBlockButtons、compact table、expandable quotation、document block等が追加された。

Official:
- https://core.telegram.org/bots/api-changelog
- https://core.telegram.org/bots/api

TGserver relevance:

- Rich Messages: operator-facing status / incident / diagnosticsの表現力向上に有用。ただしDurable log/storage authority formatにはしない。
- Ephemeral Messages: private operational responseには利用可能性があるが、durable storage用途には不適。
- Communities:複数chatを上位概念で束ねる余地がある。ただしBot API側の管理機能はまだ初期段階なのでcore dependencyにしない。

### 3.2 Current dependency gap

Current `package.json` pins `node-telegram-bot-api` to `^1.1.2`.

Upstreamでは2026-08-24にv2.1.0がBot API 10.3対応を含んでいる。v2系はv1と互換性がないため、単純なdependency bumpではなくmigrationまたはprovider abstractionが必要。

Reference:
- https://github.com/yagop/node-telegram-bot-api/blob/master/CHANGELOG.md

## 4. File transport capabilities

### 4.1 Hosted Bot API

Official Bot API limits:

- `getFile`: download最大20MB
- `sendDocument`: upload最大50MB
- `file_id`:再利用可能でpersistentとして扱える
- `file_unique_id`:時間・botを跨いで同一性判定に使えるがdownload/reuseには使えない

Official:
- https://core.telegram.org/bots/faq
- https://core.telegram.org/bots/api

Current TGserverの約19MiB chunk + manifest方式は、hosted Bot APIのdownload 20MB制約に対する合理的fallbackになっている。

### 4.2 Local Bot API server

Telegram公式Local Bot API serverの`--local` modeでは以下が可能。

- file download size limitなし
- upload最大2000MB
- local path / `file://` upload
- HTTP webhook
- 任意local IP / port
- `max_webhook_connections` 最大100000
- `getFile`でabsolute local path取得

Official:
- https://core.telegram.org/bots/api#using-a-local-bot-api-server
- https://github.com/tdlib/telegram-bot-api

TGserver relevance:

- Optional providerとして導入すれば、大容量objectでchunk/message数を大幅に減らせる。
- Hosted modeを捨てる必要はなく、capability-driven transportにするのが合理的。
- Local Bot API移行には`logOut`等の切替手順、`api_id`/`api_hash`、sidecar lifecycleが必要。

### 4.3 MTProto file transport

MTProtoでは専用file transfer session、parallel session、part upload/download等が利用できる。

Official:
- https://core.telegram.org/api/files

これは高度なprovider候補だが、Bot APIより認証・session・file reference管理が複雑。vNext coreの第一実装ではなくoptional backend候補とする。

## 5. Message and locator capabilities

### 5.1 Message IDs

Bot APIは送信成功時にMessageを返し、`message_id`を取得できる。TGserver current codeは既にfile chunkとmanifestの`message_id`を保持している。

Raw MTProtoでは `messages.getMessages` / `channels.getMessages` によりmessage ID指定取得が可能で、bot利用可能と公式に明記されている。

Official:
- https://core.telegram.org/method/messages.getMessages
- https://core.telegram.org/method/channels.getMessages

vNextではlocatorを暗黙文字列ではなく構造化する価値が高い。

Candidate fields:

- provider
- bot identity / credential slot ID
- chat_id
- message_thread_id
- message_id
- file_id
- file_unique_id
- manifest version / generation

### 5.2 Batch copy / forward

Bot API `copyMessages` / `forwardMessages` は一度に1-100 message IDを扱い、album groupingも維持する。

Official:
- https://core.telegram.org/bots/api#copymessages
- https://core.telegram.org/bots/api#forwardmessages

Generic uses:

- topic / group migration
- archive / compaction
- rebalancing
- no-reupload relocation

制約のあるmessage typeやprotected contentはfallbackが必要。

### 5.3 Batch delete

Bot API `deleteMessages` は1-100 IDsを一度に削除できる。各messageのdelete制約は残る。特に通常messageは原則48時間制約がある。

Official:
- https://core.telegram.org/bots/api#deletemessages

Current TGserverのrollback/deleteはsingle-message loopであるため、48時間内のrollbackやrecent cleanupではbatch deleteがgeneric optimization候補。

## 6. Forum topic capabilities

Bot APIでは以下を利用可能。

- createForumTopic
- editForumTopic
- closeForumTopic
- reopenForumTopic
- deleteForumTopic
- unpinAllForumTopicMessages
- General topic controls
- `message_thread_id` routing

Official:
- https://core.telegram.org/bots/api

Topic lifecycleをACTIVE / SEALED / REOPENED等で管理する基盤に利用できる。

### 6.1 Topic enumeration change from old design assumption

旧 `DESIGN_DECISIONS.md` は「Telegram APIにtopic全列挙APIはない」としている。

2026年のMTProto APIではforum topic listingが追加されており、current raw APIには `messages.getForumTopics` / `messages.getForumTopicsByID` が存在する。ただし公式Method pageでは `messages.getForumTopics` はOnly usersであり、Bot API HTTP surfaceには全topic列挙APIは確認できない。

Official:
- https://core.telegram.org/api/forum
- https://core.telegram.org/method/messages.getForumTopics
- https://core.telegram.org/api/layers

Therefore:

- Bot API only modeでは従来通りTGserver側registry/stateが必要。
- Raw user-authenticated MTProtoを採用する場合のみtopic enumerationをaudit/reconciliationへ利用できる可能性がある。
- user-auth sessionをdefault dependencyにはしない。security / operations / Terms確認を含めoptional research対象とする。

## 7. Pin / marker capabilities

Telegramは複数message pinをサポートし、forum topic内のpinsを一括解除できる。

Official:
- https://core.telegram.org/api/pin
- https://core.telegram.org/bots/api#unpinallforumtopicmessages

Generic uses:

- topic marker
- schema/generation checkpoint
- recovery marker
- operator-visible state pointer

ただしpinを唯一のregistry authorityにせず、TGserver durable registryの検証材料として扱う。

## 8. Rate-limit model

Official Bot FAQ:

- single chat: 1 message/secを超え続けない
- group: 20 messages/min
- bulk: approximately 30 messages/sec
- 429には`retry_after`が返る
- Paid Broadcastsは条件付きで最大1000 msg/secだが、内部Storage基盤の通常設計前提にはしない

Official:
- https://core.telegram.org/bots/faq

Current TGserverはglobal single token bucketのみなので、vNextでは少なくとも以下のmulti-dimensional rate modelが必要。

1. per-chat/group budget
2. per-bot global budget
3. operation class / priority reservation
4. Telegram `retry_after` feedback cooldown
5. queue depth / predicted drain time backpressure

## 9. Search capabilities

Bot API HTTP surfaceには、TGserver用途のmessage history全文検索・全topic enumerationを汎用に行うAPIはない。

Raw MTProtoは `messages.search` 等を持つが、current official docsではmessage searchはOnly users。TGserverのgeneric bot-based core search authorityをRaw Telegram searchに依存させるべきではない。

Official:
- https://core.telegram.org/api/search
- https://core.telegram.org/method/messages.search

Conclusion:

- Telegram = durable authority / object store
- Meilisearch = rebuildable search index
- TGserver registry/ledger = locator and lifecycle authority

という既存思想は継続価値が高い。

## 10. Webhook / incoming update capabilities

Bot API webhookは以下を提供する。

- secret_token header verification
- allowed_updates selection
- pending_update_count / last_error information
- cloud Bot APIではmax connections 1-100
- Local Bot APIでは最大100000

Official:
- https://core.telegram.org/bots/api#setwebhook

Current TGserverは`polling:false`でoutbound中心。将来のreconciliation / admin-control / delete update tracking等でinbound update laneを追加する場合は、pollingではなくauthenticated webhook adapterをgeneric optionとして設計できる。

## 11. Rich Messages 10.3

Rich Messagesはtable、details、buttons、document block、expandable quotation等を持つ。

Official:
- https://core.telegram.org/bots/api
- https://core.telegram.org/bots/api-changelog

TGserver coreへの適用候補:

- operator status summary
- incident diagnostics
- audit result tables
- recovery action buttons
- expandable error details

Do not use as raw log/storage authority encoding. Durable records remain machine-readable canonical data.

## 12. Current code/design inconsistencies requiring vNext decision

### P0-1: Telegram First invariant mismatch

Design authority:

`Telegram commit -> Meili index`

Current code:

`Meili add -> Telegram fire-and-forget -> accepted`

This can create indexed entries that are not committed to Telegram. vNext must define one state model and make code/tests match it.

### P0-2: single global rate limiter

Current one bucket cannot model Telegram's per-group + global + 429 feedback dimensions and cannot exploit multiple groups fairly.

### P0-3: transport capability is hard-coded

Current chunk strategy assumes hosted Bot API constraints. Local Bot API can materially change optimal transport. Backend capability discovery is needed before choosing direct vs chunked transport.

### P0-4: registry split

Static `storage-registry.json`, `.tgs-state/topics.json`, Redis mappings and file manifests each carry partial routing/state truth. vNext needs an explicit authority hierarchy and recovery model.

### P0-5: library generation gap

Current dependency stays on node-telegram-bot-api v1.1.x while Bot API is 10.3 and upstream v2.1.x includes current API generation. vNext needs either:

- controlled v2 migration,
- a generated/direct HTTP Bot API adapter,
- or a provider abstraction supporting both during migration.

## 13. Generic capability candidates

### Foundation / P0 candidates

1. Telegram Provider abstraction: hosted Bot API / Local Bot API / optional future MTProto adapter.
2. Capability discovery: runtime-reported feature and limit matrix.
3. Durable delivery ledger: accepted -> queued -> telegram_committed -> indexed.
4. Idempotent internal object/message operation keys.
5. Hierarchical adaptive rate limiter and scheduler.
6. Durable generic registry for groups/topics/generations.
7. Structured Telegram locator contract.
8. Reconciliation/audit engine.
9. Strong integrity manifest: SHA-256 + size + schema version.
10. Current code/design invariant repair.

### Throughput / lifecycle candidates

11. Multi-group pool and static/weighted placement.
12. Multi-topic generation and topic rotation.
13. Topic seal/reopen lifecycle.
14. `deleteMessages` batch cleanup.
15. `copyMessages`/`forwardMessages` migration/rebalance.
16. local Bot API large-file direct transport with chunk fallback.
17. separate worker lanes for logs/files/control operations.
18. durable retry queue / DLQ.
19. queue backpressure and admission control.
20. deterministic index rebuild / replay checkpoints.

### Operations / observability candidates

21. `/capabilities` endpoint.
22. `/ready`, `/live`, enhanced `/health`.
23. OpenMetrics metrics endpoint.
24. per-group throughput / queue latency / 429 / index lag / drift metrics.
25. generic admin API: provision, seal, reopen, verify locator, replay, reindex.
26. Rich Message operator reports as optional presentation adapter.
27. provider health and local Bot API migration checks.
28. disaster-recovery export / restore simulation.
29. compatibility matrix tests for hosted/local providers.
30. Telegram API capability regression job tracking Bot API/layer changes.

## 14. Explicit non-goals for vNext core

- Consumer-specific user/project/folder/business rules
- Consumer-specific quota/billing logic
- Telegram-native search as the sole search authority
- Raw user-authenticated MTProto as an unconditional dependency
- Rich Messages as canonical log/storage representation
- automatic production migration without benchmark and handover gate

## 15. Research status

- Telegram Bot API current features: REVIEWED
- Local Bot API: REVIEWED
- Raw API topic/message/file capabilities: REVIEWED
- Current TGserver code gap: REVIEWED
- vNext feature selection: PENDING MASTER REVIEW
- implementation: NOT STARTED
- main merge: NO
- runtime switch: NO
