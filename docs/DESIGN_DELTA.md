# TGS — DESIGN DELTA

> 本文書は既存設計を上書きせず、Current実装で追加・変更された設計差分だけを追跡する。`docs/DESIGN_DECISIONS.md` と原本設計は保持する。

## 2026-10-05｜Canonical Development Event v1 internal ingress

### 変更内容
- TGserver ZERO v1.5へ `POST /internal/development/events` を追加する。
- `gace.development.event.v1` をTGserver入口で厳格検証し、`project.repository + project.stream` を `.github/tgserver-zero-project-map.json` から中央解決する。
- 解決した `project_id` が `storage-registry.json` に存在することを確認し、未登録Repository / stream / Registry不一致はfail-closedで拒否する。
- Canonical Eventを既存`LogEntry`互換入力へ変換し、既存`IngestPipeline`へ渡す。既存`POST /ingest` / `POST /ingest/bulk`契約は変更しない。
- Telegram表示は既存BatcherのトップレベルJSON `text`抽出を再利用し、`summary`だけを人向け表示する。一方、Meilisearchへ渡す`message`にはCanonical Event全体を保持する。
- `occurred_at`は既存`event_timestamp`へ接続し、legacy `timestamp`互換AliasはSanitizerに任せる。`ingested_at`は引き続きTGserver側のみが付与する。
- Development Eventでは`event_id`を第一Idempotency KeyとしてRedis hot stateへ保持し、同一`event_id`のPayload差分はConflictとして拒否する。
- Canonical laneだけは`IngestPipeline`へ`requireRawDelivery=true`を指定し、Telegram raw保存完了後にのみ`event_id=done`へ確定する。旧`/ingest`は従来どおりnon-blocking deliveryを維持する。
- Runtime imageは既存正本 `.github/tgserver-zero-project-map.json` をそのままcopyし、別Mappingを作らない。

### 理由
G-ACE Development Platform Wave 1で、Development Activityを既存Runtime Log経路を壊さずTGserver ZEROへ保存する共通入口が必要になった。既存Pipelineを再利用しつつ、Canonical ContractのSchema / Mapping / Idempotencyを入口Adapterで保証するため。

### 影響範囲
- `src/ingest/development-event.ts`
- `src/ingest/development-event.test.ts`
- `src/ingest/pipeline.ts`
- `src/api/server.ts`
- `Dockerfile`
- `package.json`
- `.github/tgserver-zero-project-map.json` は内容変更なし。Runtime imageから同じ正本をread-only参照する。

### 維持する境界
- TGserver vNextは変更しない。
- Webhook Gateway / DevLog Relayは実装しない。
- 新しい公開Log API、別Database、別Search Engine、別Project Mapping Authorityを作らない。
- Secret / Provider / Telegram Topic / Runtime / Productionを変更しない。
- legacy `/ingest` の `accepted != durable completion proof` を変更しない。
- Telegram raw authority / Meilisearch rebuildable index / Redis hot stateの責務分離を維持する。

### Failure / Retry
- malformed Schema / enum / bounds / event_id mismatch: reject。
- unknown repository / stream: reject。
- MappingとStorage Registryの不一致: fail-closed。
- 同一event_id + 同一Payload: duplicate。
- 同一event_id + 異なるPayload: conflict reject。
- raw Telegram delivery失敗: Redis pending claimを解放し、Retry可能にする。未保存Eventを`done`扱いしない。
- 同時Retryでpending中の場合: `EVENT_IN_PROGRESS`としてConflictを返し、二重配送を抑制する。

### Verification
- Task Issue: #44
- Draft PR: #45
- Source commit: `235b0611cd4b271953e966dce03c095e7b64e7a3`
- GitHub Actions: TGS CI #336 `SUCCESS`
- `npm ci`: PASS
- `npm test`: PASS
- Production deploy / Runtime E2E: `NOT_RUN`。Master Approval Boundaryの外側であり、このChange Unitでは実施しない。

## 2026-10-07｜DevLog producerをGeneric Internal Event APIへ統一

### 変更内容
- 既存`collector/devlog_producer.py`のdurable SQLite outbox / redactionを再利用する。
- 旧Generic HMAC ingress署名送信を廃止し、Webhook Gatewayの既存Product-neutral `POST /internal/events`へ送る。
- Mappingは`eventId=event_id`、`eventType=gace.development.event.v1`、Consumer設定の`sourceId`、固定`destinationId=tgserver-development-events`、`time=occurred_at`、`data=Canonical Event`。
- Producer側でもCanonical Schema / enum / bound / event_idを検証し、redaction後のEventだけをoutboxへ保存する。
- Internal API Tokenはraw token envとして受け、ProducerがBearer headerを組み立てる。固定User-Agentを付与し、Python標準User-AgentがCloudflareで拒否された既知回帰を防ぐ。
- Gateway 202 durable receiptを確認した後だけoutboxをacceptedへ進める。

### 理由
Wave 1の正しいIntegration AuthorityはWebhook Gateway Issue #13であり、Development専用Gateway CoreやGeneric HMAC専用経路ではなく、既存Generic Internal Event APIを再利用するため。Canonical Logの重複・再送・Secret境界をGatewayのProduct-neutral durable pipelineへ統一する。

### 維持する境界
- TGserver direct fallbackなし。
- 任意destination / 任意Gateway path / Secret値をEventへ入れない。
- Telegram raw authority / Meili rebuildable index / Redis hot stateは変更しない。
- legacy Server Log forwarderの`/ingest/bulk`移行経路はこのChange Unitで切替えない。
- Production deploy / Secret injection / live E2Eは別Gate。

### Verification
- Producer unit regressionをTGS CIへ追加。
- Gateway側Product-neutral idempotency integrityはPR #20でmainへ反映済み。
- Gateway側`tgserver-development-events` destinationはPR #21でmainへ反映済み。
- Runtime E2EはSource Merge後に別途実施する。

## 2026-10-29 JST — ZERO stdout outbox freshness and fair catch-up

Live readback after the prior recovery showed confirmation growing (57k→70k)
but the global oldest-row selection was still sending October 6 records while
October 29 events waited in the durable outbox. This is producer admission
starvation, not a missing Topic or a reason to change the Telegram budget.

The existing ServerLogForwarder now shares admission between recent events
(event time within 24h, newest first) and historical catch-up (oldest captured
row first per Project). When both lanes have work, one admitted position in five
is recent and four historical; an empty lane lends its position to the other.
Both lanes rotate registered Projects. The position and Project cursors persist
in the existing SQLite outbox and advance with the validated acceptance update,
so small batches/restarts do not reset the ratio. Payload/event identities,
source cursors, all retained rows, native severity and Telegram post-flush
confirmation remain intact. This intentionally changes producer selection order;
per-Topic FIFO batching, static routing, 20 messages/min budget and Phase 2b
GroupScheduler boundaries are unchanged. Recent logs can still wait behind
previously accepted work; no bounded-latency/exactly-once guarantee is added.

Two expression indexes bound Project and recent selection. A private copy of
the real outbox qualifies the query without calling ingest or Telegram. Existing
1000 recent-accepted ceiling and 100-row batch ceiling remain in force.

The same collector writes private metadata-only `server-log-status.json` in its
existing state directory: observed/last-success times, counts, last acceptance
attempt and source errors/message cursors. It carries no raw payload, Topic ID
or credential. Last source message time is not a polling heartbeat, zero new
messages is not a failure, and confirmed totals include historical receipt
reconciliation. No new daemon, external monitor, AI worker or public API.

## 2026-10-29 JST — consolidate system-log recovery paths

Audit found the older finite backfill still had its own unlimited HTTP send
loop, bypassing the resident engine's admission caps/fair selection. The finite
CLI now delegates one bounded cycle to the same engine. A process lock on the
resolved SQLite path establishes a single writer before schema mutation. This
is mutual exclusion, not an expansion of server/API authority.

The engine separates capture, confirm and submit responsibilities. Receipt
evidence is cached/tail-read and only pending matching hashes are updated;
complete line/rotation/history semantics are preserved. Bulk responses are
handled per item: accepted siblings persist, bad items retain their payload and
back off in the existing two-hour retry window. Status exposes rejected waiting
separately. Full malformed responses remain fail-closed. Scheduling positions
advance with a correlated response including explicit rejections, preventing a
bad record from continually taking the first slot; no accepted/raw success is
inferred from that advancement.

The onboarding audit checks every Repo/stream mapping so unrelated drift cannot
hide behind a healthy selected Project. The forwarding contract is consolidated
in SERVER_LOG_FORWARDING.md; dated history stays in WORK_REPORT/Current.

## 2026-10-29 JST — explicit Project and Group administration

Baseline onboarding required manual edits across registry, labels, Reader map and
system manifest. The read-only audit did not provide registration or growth.
Added owner-side plan/apply/recovery with input hashes, identity reuse, shared
provision locking and a durable private journal. Capacity respects both configured
project and topic budgets, bounded by ten projects; no new twenty-topic policy.
server-core supplies only an argv-based Docker router to this owner implementation
and the existing single-project provisioner. Group enrollment records a supplied
existing Forum, not a Bot-created Group. Runtime routing stays static and existing
IDs/state stay unchanged. Source registration does not reload containers or prove
raw storage. Roll-forward refuses external edits; completed private journals retain
before contents. Revert Source entry points to disable new administration; never
revert live Topics or erase provider history as a code rollback.

## 2026-10-29 JST — registration through runtime verification

Previous central routing stopped at separate Source/provision commands; runtime
reload and discovery of the authoritative files remained manual. Added owner-side
resumable orchestration and lookup. The workflow persists new-project provenance
before effects, reuses exact identities, refuses unverified historical Topic gaps,
and composes only changed resident services after env/mount checks. Failed runtime
reflection restores private old file bindings while retaining provider Topics and
durable queues. No daemon, new Bot, second registry or new write API.

Health exposes hashes of actual startup objects used by Router/Development ingress;
metadata file readback alone is not proof of loaded state. Collector's observed
manifest is also checked. The normal server-core command is register, not repeated
manual phase instructions. Exact authority paths are returned by lookup; the
server-core machine contract is a discovery router only. Existing Source/Provider
locks, intent reconciliation and rate/message budgets remain. Rollback retains
new Topic IDs; registration completion does not claim Producer raw/search E2E.

## 2026-12-11 — ZERO search correlation candidate

Master requested searchable posting and reliable search. Canonical redacted development logs gain a compact event ID, log hash and event time marker in Telegram, while ordinary legacy log display and existing routing remain unchanged. The index stores validated event_id and observed request IDs as fields, with optional exact filters in the existing /search and central Reader. The legacy free-text query remains available for old unstructured records. Meili document writes and filter settings must reach succeeded task status rather than only enqueue. This candidate does not certify historical index coverage, recover missing producer events, or alter the existing raw-delivery and dedup contract. No provider, secret, topic or deployment change. Historical backfill and durable failed-index recovery require separate verified work before full acceptance.

Follow-up: confirmed Telegram batches are durably queued in the existing private .tgs-state mount before asynchronous correlation writes. A retry resumes the same Meili task UID after timeout and retains failed documents until successful indexing. No Telegram resend, second database, or service. Global pending batch count is reported separately from coverage. The settings update is additive and runs only for missing attributes. This is still not a proof of full historical coverage; the spool only covers new raw deliveries from the candidate runtime.

Follow-up: canonical request_id now passes strict relay/producer/ingress validation, and raw-confirmed pending documents can be retrieved for scoped exact lookups during index miss/outage. Legacy exact searches automatically fall back on a structured miss, preserving route-specific cursor and explicit incomplete evidence. This does not restore logs missing from both index and verified raw source. No deployment or secret/provider changes.

Canonical requireRawDelivery events now bypass the initial optimistic index write: confirmed Telegram flush supplies the index queue. Legacy Host request markers preserve IDs hidden in rendered JSON text. Bare SHA-256 lookup retains digest compatibility. The user-facing evidence distinguishes pending raw-confirmed results from completed index queries. Actual source event collection for P008 remains a separately owned producer connection, not a registration or search-filter issue.

Master 2026-12-11 search repair latest candidate supersedes earlier canonical-only marker scope. All log types now retain compact searchable identifiers in the Telegram display; independent request/event/hash/SHA256 filters, local all-term verification, scoped legacy fallback, cap-aware partial evidence and additive numeric-time/identity metadata recovery are implemented. Existing real corpus was downloaded privately and SHA-256 checked; no production index reset, no historical command replay or provider/auth changes. Two missing Host result receipts were found in server-core #446 and posted as new, explicitly retrospective FOUND records; #173 verified their exact stored text, not original historical posts or full stdout. Isolated Meili CI 48804058493 verified both real request/digest lookups and 2209 metadata updates. Production reflection and owner source automatic publication remain separate gates.
