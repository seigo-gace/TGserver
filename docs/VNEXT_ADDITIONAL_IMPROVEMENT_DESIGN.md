# TGserver vNext — 追加改善 完全設計書

Status: DESIGN BASELINE / IMPLEMENTATION PENDING / CUTOVER NOT APPROVED
Date: 2026-10-02 JST
Branch: `feat/tgserver-vnext-capability-20261002`
Base current main: `499d8077612a6acb6c34917f69ecb0ba77b5a2fe`

## 0. この文書の位置づけ

この文書は、TGserver v1.5/current実装を壊さず、別Branchで完成させてから引継ぎ・切替するvNextの**追加改善設計Baseline**である。

このCHATで検討・決定した内容、2026-10-02時点のTelegram公式仕様監査、current Source監査、公開GitHub prior-art監査、server-core開発規約を統合する。

既存`docs/SPEC_v1.5.md` / `docs/DESIGN_DECISIONS.md` / current mainの履歴は消さない。v1.5との差は`docs/VNEXT_DESIGN_DELTA.md`で追跡する。

この文書が定義するのはTarget Architecture / Logic / Contract / Module / State ownership / Failure recovery / Test / Cutoverであり、実装済み・Runtime PASSを意味しない。

## 1. 最終目的

TGserverを、単なるTelegram転送ServerやTelegram Driveではなく、次の汎用Infrastructureへ強化する。

```text
External Application / AI / Server / Tool / Backup Client
                    |
        Native API / S3 / WebDAV / SDK
                    |
              TGserver vNext
        +-----------+------------+
        |           |            |
      Event       Object       Search
        |           |            |
        +-----------+------------+
                    |
          Durable Control Plane
     Registry / Ledger / Auth / Policy
                    |
       Scheduler / Provider Pool
                    |
     Telegram Hosted / Local Bot API
                    |
     Group -> Topic -> Message/File
```

Commercial Managed profileは**月額／年額の定額サブスクリプション＋Storage容量無制限**を商品契約とする。

容量・Request数・転送量を従量課金へ変換しない。利用量TelemetryはCapacity、異常利用、Fairness、性能、障害、Provider制約保護のためだけに使う。

販売・決済の入口は外部Application / Sales Control Plane。TGserverはCheckout、Price、Payment settlementを持たず、購入後のTenant / Namespace / Credential / Entitlement / Routeを汎用Control APIでProvisionする。

## 2. 絶対境界

### TGserverが所有する

- Native API admission
- Generic tenant / namespace / credential primitives
- Event / Log delivery
- Object / File storage
- Deterministic routing
- Group / Topic / Generation Registry
- Telegram Provider selection
- Bot / Group scheduling
- Durable Operation Ledger
- Idempotency
- Integrity Manifest
- Search indexing / rebuild
- Retry / DLQ
- Reconciliation / audit / repair
- Tombstone / cleanup lifecycle
- Replica / failover / self-heal
- L1/L2 cache
- Capability / health / metrics
- S3 / WebDAV compatibility adapter
- Generic post-purchase provisioning API

### TGserverが所有しない

- Consumer固有User/Project/Folder model
- Consumer固有Business Logic
- AIによる意味判断
- Storefront UI
- Price計算
- Payment processor統合
- Tax / Invoice settlement
- Consumer固有Subscription画面
- Consumer固有Retention文言

下流要件は`tenant / namespace / route / tags / opaque metadata`へ抽象化し、特定Product名をCoreへ埋め込まない。

## 3. Current Sourceから必ず再利用するもの

current実装を作り直さない。責務を汎用化・昇格する。

| Current | vNextでの扱い |
|---|---|
| `src/ingest/sanitizer.ts` | Event Admission validationの既存Partとして再利用・拡張 |
| `src/ingest/classifier.ts` | Deterministic classificationとして維持。AI化しない |
| `src/ingest/batcher.ts` | Event/Text Batching Laneとして再利用 |
| `src/ingest/receipts.ts` | Idempotency/Receipt思想をDurable Ledgerへ昇格 |
| `src/ingest/router.ts` | Static mapからGeneric Route Resolverへ昇格 |
| `src/ingest/indexer.ts` | Meili Derived Index Adapterへ昇格 |
| `src/telegram/ratelimiter.ts` | 429 `retry_after`処理をHierarchical Schedulerへ昇格 |
| `src/telegram/client.ts` | Provider Adapter配下へ隔離 |
| `src/telegram/bot-file-transport.ts` | Chunk/Manifest/rollback/delete復旧LogicをGeneric Object Transportへ再利用 |
| `src/storage/chunk-manifest.ts` | Manifest v1 importer + vNext Manifest v2へ昇格 |
| `src/storage/registry.ts` | Bootstrap importer。Durable Registryへ移行 |
| Redis | Cache / lock / lease / hot route / queue coordination |
| Meilisearch | Rebuildable search index |
| Docker Compose | 本番常駐の標準実行経路 |

current `UserStorageService`にある「1 user = 1 topic」等のConsumer固有表現はCoreへ継承しない。Concurrency lock、Ownership validation、Queue直列化等の汎用Logicだけ抽出する。

## 4. server-core 5段階層型アーキテクチャ

### 4.1 Application System

`TGserver vNext`

TelegramをBackendとして、Event / Object / Search / Recovery / API compatibilityを一体提供するApplication System。

### 4.2 System

1. **API & Control System**
2. **Event Delivery System**
3. **Object Storage System**
4. **Telegram Provider & Scheduling System**
5. **Search & Index System**
6. **Recovery & Reconciliation System**
7. **Security & Tenancy System**
8. **Observability & Operations System**
9. **Compatibility Protocol System**

### 4.3 Component

- Admission Component
- Tenant/Auth Component
- Entitlement Component
- Route Registry Component
- Operation Ledger Component
- Idempotency Component
- Scheduler Component
- Provider Pool Component
- Group Pool Component
- Topic Generation Component
- Event Batcher Component
- Object Transport Component
- Manifest Component
- Integrity Component
- Encryption Component
- Replica Component
- Cache Component
- Meili Index Component
- Reconciliation Component
- Cleanup/GC Component
- S3 Adapter Component
- WebDAV Adapter Component
- Operator Presentation Component
- Metrics Component

### 4.4 Feature

例:

- `Event ingest -> validate -> dedup -> route -> batch -> Telegram commit -> index`
- `Object put -> stage -> hash -> choose transport -> Telegram commit -> manifest -> publish`
- `Object get -> authorize -> cache -> Telegram -> verify -> stream`
- `Delete -> tombstone -> physical cleanup -> verify`
- `Group rotate -> drain -> successor topic/group -> route swap`
- `Provider failover -> cooldown -> alternate bot/provider`

### 4.5 Part

最小変更理由を持つPartとして、Hash計算、Token validation、429 parse、Topic state transition、Manifest validation、Cache lookup等を配置する。

5段は論理分類であり、各段を必ず別Directoryにしない。

## 5. Logical Architecture

```text
                         +----------------------+
                         | External Sales Plane |
                         +----------+-----------+
                                    |
                         Generic Control API
                                    |
+---------------+      +------------v-------------+
| Native Client |----->| API / Auth / Admission   |
+---------------+      +------------+-------------+
+---------------+                   |
| S3 Client     |-> S3 Adapter -----+
+---------------+                   |
+---------------+                   |
| WebDAV Client |-> DAV Adapter ----+
+---------------+                   |
                                    v
                     +--------------+---------------+
                     | Durable Control Plane        |
                     | Tenant / Registry / Ledger   |
                     | Route / Entitlement / Policy |
                     +-------+---------------+------+
                             |               |
                  +----------v---+       +---v---------+
                  | Event System |       | Object Sys  |
                  +------+-------+       +------+------+ 
                         |                      |
                         +----------+-----------+
                                    v
                        +-----------+-----------+
                        | Hierarchical Scheduler|
                        +-----------+-----------+
                                    v
                         +----------+-----------+
                         | Telegram ProviderPool|
                         +----+------------+----+
                              |            |
                         Hosted Bot     Local Bot API
                              |            |
                              +------v-----+
                                     |
                            Group / Topic / Message
                                     |
               +---------------------+-------------------+
               |                     |                   |
         Meili Derived Index    L1/L2 Cache      Reconciliation
```

## 6. Physical / Deployment Architecture

初期vNextは1 Compose stack内で開始するが、Control Plane / Data PlaneをContractで分離する。

```text
Docker Compose
├─ tgs-api-control        # Node/TypeScript
├─ tgs-worker-event       # initial same image, separate process/lane可
├─ tgs-worker-object      # initial same image, separate process/lane可
├─ tgs-worker-reconcile   # initial same image, separate process/lane可
├─ postgres               # durable control state target
├─ redis                  # cache/lease/coordination
├─ meilisearch            # derived search
└─ telegram-bot-api       # official Local Bot API optional provider
```

物理Process数はBenchmarkで決定する。Logic境界を先に分け、必要になるまで不要なMicroservice化はしない。

Control Plane / Data Planeを別Hostへ出す場合はmTLS等のService-to-Service Authを必須とする。

## 7. Durable State Architecture

### 7.1 Authority

| Data | Authority |
|---|---|
| Telegram payload | Telegram committed message/file |
| Logical object/event identity | TGserver Durable Control Store |
| Operation state | Durable Operation Ledger |
| Route/group/topic placement | Durable Registry |
| Search | Meili derived index |
| Hot route/lease/cache | Redis |
| L2 content cache | Local NVMe, rebuildable |
| Commercial payment state | External Sales Control Plane |
| TGserver entitlement mirror | TGserver Control Store |

### 7.2 Durable Control Store

Managed profileのTargetはPostgreSQL。理由:

- unique/idempotency制約
- transaction
- concurrent worker safety
- state machine整合
- multi-tenant index
- horizontal expansion path

RedisやJSON FileをDurable Registry/Ledgerの正本にしない。

Self-hosted lightweight profileのSQLite supportは将来`ControlStore` Adapterとして検討できるが、Managed vNextの第一正本にはしない。

### 7.3 Candidate tables

```text
tenants
namespaces
credentials
entitlements
providers
bot_slots
group_pools
groups
topics
route_bindings
objects
object_versions
object_chunks
replicas
operations
operation_attempts
idempotency_keys
tombstones
reconciliation_findings
usage_telemetry_rollups
```

Raw Bot Token / Secret / Encryption Key materialは保存しない。DBはcredential reference / key_idのみ保持する。

## 8. Generic Identity Model

```text
Tenant
  -> Namespace
     -> Route
        -> Event or Object
```

Telegram placementはProduct entityから独立させる。

```text
provider_pool
 -> bot_slot
 -> group_pool
 -> group/chat
 -> topic generation
 -> message/file
```

### Structured Locator

```ts
type TelegramLocator = {
  providerId: string;
  botSlotId: string;
  chatId: string;
  messageThreadId?: number;
  messageId: number;
  fileId?: string;
  fileUniqueId?: string;
  generation?: number;
  manifestVersion?: number;
};
```

`message_id`単独をIdentityにしない。最低でも`chat_id + message_id`を保持する。

Normal Data APIへRaw Locatorを露出しない。Admin/Recovery Scopeだけ取得可能にする。

## 9. Initial Telegram Topology

vNext開発はcurrent mainのBot/Groupを一切変更せず、新規隔離資源で行う。

| Logical Group | Role | Initial State |
|---|---|---|
| `TGS-VN-OPS-01` | control/audit/reconcile/DLQ | ACTIVE |
| `TGS-VN-EVENT-01` | event/log/text | ACTIVE |
| `TGS-VN-OBJECT-01` | object primary | ACTIVE |
| `TGS-VN-REPLICA-01` | replica/recovery | ACTIVE |
| `TGS-VN-TEST-01` | destructive E2E/benchmark | TEST_ONLY |
| `TGS-VN-SPARE-01` | hot spare | STANDBY |
| `TGS-VN-SPARE-02` | hot spare | STANDBY |

Initial Bot:

- `TGS-VN-BOT-A`: primary
- `TGS-VN-BOT-B`: secondary/failover/parallel verification

Groupそのものの作成はTelegram platform bootstrap境界。作成後の`chat_id`登録、権限検査、Topic作成、Route、Rotation、Drain、Quarantine、FailoverはTGserver APIから行う。

## 10. Group / Topic State Machine

### 10.1 Group

```text
STANDBY
  -> VERIFYING
  -> ACTIVE
  -> DRAINING
  -> READ_ONLY
  -> RETIRED

any -> QUARANTINED
QUARANTINED -> VERIFYING / RETIRED
```

### 10.2 Topic Generation

```text
PROVISIONING
 -> ACTIVE
 -> SEALING
 -> SEALED
 -> REOPENED (operator only)
 -> DELETING
 -> DELETED

any invalid state -> QUARANTINED
```

1 logical routeはN Topic generationを持てる。

```text
route-X
  -> topic g1 SEALED
  -> topic g2 SEALED
  -> topic g3 ACTIVE
```

物理Topicは1つのlogical owner/namespace/routeへ専有させる。Groupは複数Tenant/Routeを収容できる。

## 11. Routing Logic

### Input

```text
tenant_id
namespace_id
route_key
class
event/object
priority
opaque tags
```

### Resolution

1. Tenant/Authを検証。
2. Active Route BindingをRegistryから取得。
3. Bindingが健康ならActive Topic generationを返す。
4. TopicがRotation条件ならsingle-writer lockを取得。
5. Successor TopicをProvision。
6. Registry transactionでActive generationをswap。
7. 旧TopicをSEALEDへ遷移。
8. Callerへはroute/object IDのみ返し、物理変更を隠す。

Route CacheはRedisへ置いてよいが、Cache miss時はDurable Registryへ戻る。

## 12. Placement / Group Selection Logic

Group選択を固定Project数だけで決めない。

Candidate signals:

- group state
- bot/provider health
- active topic count
- recent message/write rate
- observed queue wait p95/p99
- observed Telegram latency
- 429/flood-wait cooldown
- recovery backlog
- estimated bytes/message growth

Exact weight / thresholdはBenchmark-derivedとし、このDesignに推測値を固定しない。

Selection:

```text
eligible ACTIVE groups
 -> hard-exclude cooldown/quarantine/read-only
 -> normalize measured pressure
 -> choose lowest safe pressure score
 -> deterministic tie-break
```

拡張順:

1. Topic generation rotation
2. SPARE groupを該当Poolへ昇格
3. 新Group追加
4. Bot/global pressureが残る場合にBot slot追加

## 13. Hierarchical Scheduler

current single bucketを次へ昇格する。

```text
Provider/global budget
  -> Bot slot budget
    -> Group/chat budget
      -> Operation class
        -> Tenant fairness
          -> FIFO + age boost
```

Operation class:

- CONTROL
- RECOVERY
- EVENT_HIGH
- EVENT_NORMAL
- OBJECT_WRITE
- OBJECT_READ
- REPLICA
- INDEX_SIDE_EFFECT

Rules:

- Telegram `retry_after`を最優先Cooldownとして採用。
- 1 Groupの429で無関係Groupを全面停止しない。
- Object大量転送でControl/Eventを飢餓させない。
- Queue age boostで低Priorityの永久飢餓を防ぐ。
- Tenant fairnessで1 workloadが全体を占有しない。
- Budget値は公式制約＋実測から決める。

## 14. Provider Architecture

```ts
interface TelegramProvider {
  capabilities(): ProviderCapabilities;
  health(): Promise<ProviderHealth>;
  sendText(...): Promise<TelegramLocator>;
  sendDocument(...): Promise<TelegramLocator>;
  getFile(...): Promise<Readable>;
  deleteMessages(...): Promise<DeleteResult>;
  copyMessages?(...): Promise<TelegramLocator[]>;
  forwardMessages?(...): Promise<TelegramLocator[]>;
  createTopic(...): Promise<number>;
  editTopic(...): Promise<void>;
  closeTopic(...): Promise<void>;
  reopenTopic(...): Promise<void>;
}
```

Provider:

1. `HostedBotApiProvider`
2. `LocalBotApiProvider`
3. `MtprotoAuditProvider` — optional/deferred; Core dependencyにしない

Coreは固定Telegram limitをhardcodeせずProvider capabilityからTransportを選ぶ。

## 15. 公開Source Component Reuse Gate

server-coreのReuse Priorityに従い、Code生成前に外部Componentを選別する。

### 15.1 直接Componentとして採用候補

| Source | License fact | vNext利用方法 | Status |
|---|---|---|---|
| `tdlib/telegram-bot-api` | BSL-1.0 | Official Local Bot API ServerをDocker sidecarとして利用。再実装しない | ADOPT CANDIDATE |
| `yagop/node-telegram-bot-api` | MIT | Node Bot API client。current `^1.1.2`から2.x migrationはProvider Adapter内部だけで行う | ADOPT CANDIDATE |
| `tgdrive/teldrive` | MIT | Range/prefetch/session/file-management実装のfile-level reuse候補。Go codeのため無理な移植はせず、明確なPartのみ | REVIEW PER FILE |
| `golang-design/tgstore` | MIT | Telegram-backed encrypted object/chunk concurrencyの小さなPart/algorithm候補 | REVIEW PER FILE |
| `apache/opendal` | Apache-2.0 | Provider/Layer/Capability architectureの再利用候補。Rust runtimeを直接足すのはCost比較後 | PATTERN / OPTIONAL COMPONENT |

### 15.2 Code流用禁止・設計比較のみ

GitHub metadata上License未設定または商用Coreへそのまま持ち込むのが不適切なもの:

- `aahl/tgnas` — GitHub license metadata `null`
- `mostafa-binesh/TelegramS3` — license metadata `null`
- `realldz/tele-drive` — license metadata `null`
- `xxxsen/tgfile` — license metadata `null`
- `hoangvu12/telegram-s3` — prior auditでNo-License扱い

これらはJournal、Reconciliation、S3/WebDAV、Control/Data Plane、Cache等の**公開された設計事実の比較**にだけ使い、Sourceをcopy/vendor/portしない。

### 15.3 Strong/weak copyleft

- `NonProjects/tgbox` はLGPL-2.1。Defaultはprotocol/design比較のみ。
- AGPL系Storage ServerはManaged commercial TGserver CoreへCode copyしない。別Process利用を検討する場合もLicense reviewを先に行う。

### 15.4 Reuse Intake Gate

外部Codeを実際に採用する前に必ず記録する。

```text
REPO_URL
EXACT_TAG_OR_SHA
SPDX_LICENSE
FILES_OR_PACKAGE_USED
INTEGRATION_MODE=dependency|sidecar|vendored|ported
MODIFICATIONS
NOTICE_REQUIRED
SECURITY_REVIEW
COMPATIBILITY_TEST
ROLLBACK_PATH
```

`THIRD_PARTY_NOTICES`をRelease前に生成し、MIT/Apache/BSL等の条件を満たす。

## 16. Local Bot API Strategy

Official `tdlib/telegram-bot-api`を再利用する。

```text
TGserver Provider
  -> LocalBotApiProvider
     -> official telegram-bot-api sidecar
        -> Telegram
```

利点:

- Hosted制約とLocal capabilityを分離
- Local path upload等をProvider capabilityとして利用
- Provider endpointをTGserver内部Networkへ限定

Local unavailable時はHosted providerへFallbackできる。ただしTransport layout差はManifestで吸収する。

## 17. Object Storage Logic

### 17.1 Put flow

```text
Request
 -> Auth/Tenant/Entitlement
 -> Idempotency lookup
 -> Operation Ledger RECEIVED
 -> metadata validation
 -> streaming stage / hash
 -> route resolve
 -> transport strategy choose
 -> Telegram upload
 -> integrity verify
 -> manifest commit
 -> object version COMMITTED
 -> index enqueue
 -> cache optional
 -> response
```

ObjectはTelegram chunkが一部存在するだけでは利用可能にしない。**Manifest + Durable Control Store commitでatomic visibility**を作る。

### 17.2 Transport selection

```text
provider direct capability >= object size
  -> DIRECT
else
  -> CHUNK_MANIFEST
```

Policyが暗号化、Replica、Range特性のためChunkを選択してもよい。

### 17.3 Manifest v2

```json
{
  "schema": "tgs.object.manifest.v2",
  "object_id": "...",
  "version": 1,
  "logical_bytes": 123,
  "sha256": "...",
  "encryption": {"profile":"...","key_id":"..."},
  "layout": "direct|chunked",
  "chunks": [
    {
      "index": 1,
      "bytes": 123,
      "sha256": "...",
      "locator": {
        "provider_id": "...",
        "bot_slot_id": "...",
        "chat_id": "...",
        "message_thread_id": 1,
        "message_id": 2,
        "file_id": "..."
      }
    }
  ]
}
```

current `astera.storage.chunks.v1`はlegacy importerで読み、v2へ無理に書換えない。

## 18. Integrity / Encryption

### Integrity

- whole-object SHA-256
- per-chunk SHA-256
- declared bytes vs received bytes
- download reconstruction bytes
- Manifest schema/version validation

### Encryption

Managed commercial storageではServer-side envelope encryptionをTargetにする。

- per-object/per-version random DEK
- authenticated encryption
- Manifestへ`key_id`/profileだけ記録
- Key materialをTelegram/Meili/Logへ置かない
- Tenant key rotationをObject rewriteなしでも可能なEnvelope構造にする

具体Algorithm/Key providerはSecurity Design/implementation時にNode runtime supportとKMS/Vault contractを再確認して固定する。推測で独自暗号を作らない。

## 19. Download / Range / Cache Logic

```text
GET object
 -> authorize ownership
 -> L1 memory cache lookup
 -> L2 NVMe cache lookup
 -> manifest/layout resolve
 -> Telegram provider read
 -> parallel bounded prefetch when chunked
 -> per-chunk verify
 -> whole-stream integrity policy
 -> client stream
```

L1/L2は正本ではない。削除・破損時はTelegramから再構築する。

Range requestはLogical byte offsetからChunk mapへ変換する。必要Chunkだけ取得する。

Concurrencyはbounded。全Chunk同時無制限取得は禁止。

## 20. Event / Log Logic

currentの決定論的思想を維持する。

```text
Event
 -> sanitize
 -> classify
 -> idempotency
 -> durable operation
 -> route
 -> severity/class batch
 -> scheduler
 -> Telegram commit
 -> receipt commit
 -> Meili index
```

**Telegram First, Index Second**へ戻す。

current `pipeline.ts`の「Meili first + Telegram fire-and-forget + routing errorでもaccepted」はvNextでは禁止する。

API statusを区別する。

- `accepted`: durable queue/ledgerへ受理済み
- `committed`: Telegram commit確認済み
- `indexed`: derived index反映済み

Callerが同期commitを必要とする場合とasync operation tokenを選べるContractにする。

## 21. Durable Operation Ledger / Idempotency

Canonical state:

```text
RECEIVED
 -> VALIDATED
 -> QUEUED
 -> PROVIDER_PENDING
 -> PROVIDER_COMMITTED
 -> INDEX_PENDING
 -> COMMITTED
```

Additional:

```text
VALIDATION_REJECTED
RETRY_WAIT
AMBIGUOUS_PROVIDER_ACK
QUARANTINED
DEAD_LETTER
DELETE_TOMBSTONED
CLEANUP_PENDING
DELETED
```

Mutation APIは`Idempotency-Key`を受ける。

同じKey + 同じcanonical request hash:
- 既存Operationを返す

同じKey + 異なるrequest hash:
- conflictとしてfail-closed

## 22. Ambiguous Telegram Acknowledgement

Bot APIで送信後Network切断しmessage_idを受け取れない場合、**未送信と断定しない**。

Providerによって確認能力が違うため:

1. state=`AMBIGUOUS_PROVIDER_ACK`
2. Blind retryを即実行しない
3. provider-specific evidenceが取れる場合だけreconcile
4. Object chunkの場合はLogical commit前なので重複physical orphanを非表示のまま隔離できる
5. orphan候補はGC前にEvidenceを確認
6. Bot APIのみで証明不能ならOperator/expiry policyへ送る

MTProto等の強い照合機能を後で入れてもCore state machineは変更しない。

## 23. Delete / Tombstone / GC

current restart-safe deleteを一般化する。

```text
DELETE request
 -> ownership/auth
 -> tombstone durable commit
 -> user-visible object disappears
 -> cleanup job
 -> deleteMessages batch if safe
 -> retry remaining refs
 -> physical delete verified/best evidence
 -> DELETED
```

Telegram側削除制約により物理削除不能な場合は、Logical deletionを維持し、findingを残す。

Manifest/Chunk refsは最初の破壊操作前にDurable Control Storeへ固定する。

## 24. Replica / Failover / Self-heal

Replication policyはObject/Event classごとに設定可能。

```text
replica_count=0|1|2...
```

PrimaryとReplicaを同一障害Domainに置かないよう、別Group pool / 必要時別Bot slotを選択する。

Read:

1. Primary health/read
2. checksum fail / unavailable
3. Verified Replicaへfailover
4. response継続
5. repair job enqueue

Repair:

1. healthy copy checksum verify
2. bad/missing replica再作成
3. registry atomic swap
4. old locator quarantine/cleanup

全Objectを必ずReplica化しない。商品Policy/重要度/運用Costで選べる汎用機能にする。

## 25. Search Architecture

Search planeは4種類に分ける。

1. exact logical ID lookup
2. structured metadata filter
3. Meili full-text derived index
4. Telegram human navigation

Meili document candidate:

```text
record_id
tenant_id
namespace_id
route_key
type/class
tags
timestamp
severity
logical_object/event_id
payload_hash
commit_state
provider_pool
locator_ref_id
```

MeiliにRaw SecretやPrivate credentialを入れない。

IndexはVersionを持ち、Telegram + Durable Metadataからdeterministic rebuildできるようにする。

## 26. Human Navigation Adapter

Telegram固有UI機能はMachine authorityと分離して最大活用する。

### Member Tags

Operator role表示:

```text
ops
storage
audit
recovery
```

`sender_tag`はAudit補助情報に利用できるが、権限正本にしない。

### Hashtags

Operator向けMessageへ構造化Hashtagを付与可能:

```text
#event #object #reconcile #retry #recovered
```

Telegram内の人間検索補助でありMeili/Registryの代替にしない。

### Rich Messages

Status、Incident、Repair Report等の人間向けPresentationに利用する。Canonical machine payloadはJSON/DB contractを維持する。

## 27. Multi-Tenant / Authorization

Hierarchy:

```text
tenant -> namespace -> route/object/event
```

Credential:

- service API key
- scoped token
- optional signed request
- control-plane credential

Scopes例:

```text
event:write
event:read
object:write
object:read
object:delete
search:read
route:admin
provider:admin
reconcile:admin
control:provision
```

Clientが`chat_id/topic_id/message_id`を指定して権限回避できないようにする。Logical IDからTGserverが所有Locatorを解決する。

API keyはplaintext保存しない。hash/verifier + credential id + rotation/revocation stateを保持する。

## 28. Sales / Commercial Control Plane

First sales channelは外部Application。

```text
Customer
 -> External Application
 -> Payment/Subscription success
 -> TGserver Control API
 -> Tenant provision
 -> Namespace
 -> Credential
 -> Entitlement ACTIVE
 -> Route allocation
 -> Service usable
```

TGserverはPayment successを自分で判定しない。

Entitlement candidate:

```text
ACTIVE
SUSPENDED
REVOKED
```

Metadata:

```text
external_subscription_ref
term=monthly|annual
service_tier
valid_from
valid_until
```

Storage total bytesはEntitlement quotaにしない。

解約後Retention/Read-only/Delete期限は外部商品Policyで決め、TGserverはgeneric actionを提供する。

## 29. Unlimited Storage Internal Capacity Model

Customer-facing contractはUnlimitedだが、外部Provider/Server物理制約は存在する。

したがってTotal quota rejectではなく、内部Scaleで吸収する。

```text
growth
 -> topic rotation
 -> spare group activation
 -> new group provisioning
 -> bot slot expansion when needed
 -> worker/data-plane expansion
```

Transient saturationはBackpressure/Queueで吸収する。

Safety limitsは別物として残す:

- tested max single-object size
- max concurrent uploads
- request body protection
- abuse/anomaly protection
- Telegram/provider safety

これらを「容量プラン」として課金に使わない。

## 30. Native API Design

Native APIをCanonical contractとする。

### Data API

```text
POST   /v1/events
POST   /v1/events/bulk
PUT    /v1/objects/:objectId
GET    /v1/objects/:objectId
HEAD   /v1/objects/:objectId
DELETE /v1/objects/:objectId
POST   /v1/search
GET    /v1/operations/:operationId
GET    /v1/capabilities
```

### Control API

```text
POST /v1/control/tenants
POST /v1/control/namespaces
POST /v1/control/credentials
POST /v1/control/credentials/:id/rotate
POST /v1/control/credentials/:id/revoke
PUT  /v1/control/entitlements/:tenantId
POST /v1/control/routes/allocate
```

### Admin API

```text
POST /v1/admin/providers
POST /v1/admin/bots
POST /v1/admin/groups/register
POST /v1/admin/groups/:id/verify
POST /v1/admin/groups/:id/activate
POST /v1/admin/groups/:id/drain
POST /v1/admin/groups/:id/quarantine
POST /v1/admin/topics
POST /v1/admin/topics/:id/seal
POST /v1/admin/routes/:id/rotate
POST /v1/admin/reconcile
POST /v1/admin/reindex
POST /v1/admin/failover
```

### Health

```text
GET /v1/health
GET /v1/ready
GET /v1/live
GET /v1/metrics
```

MutationはAuth + Scope + Audit + Idempotencyを必須にする。

## 31. S3 Compatibility Adapter

Native CoreをS3へ従属させない。

Mapping:

```text
S3 bucket -> TGserver namespace
S3 key    -> logical object key
PUT       -> object put
GET       -> object get
HEAD      -> object metadata
DELETE    -> tombstone
Multipart -> staged operation + parts + commit
```

AWS完全互換を偽装しない。対応Operation/Consistency/ETag/Range/MultipartをCompatibility Matrixとして公開する。

SigV4認証やXML protocol parserは、実装時にMIT/Apache等のLicense Gateを通る既存Componentを優先し、新規独自実装を最小化する。

## 32. WebDAV Compatibility Adapter

Mapping:

```text
DAV root -> namespace
path     -> object path
GET      -> object get
PUT      -> object put
DELETE   -> tombstone
PROPFIND -> logical metadata listing
MOVE/COPY -> metadata/physical policyに応じたoperation
```

WebDAV AdapterはTGserver CoreのTelegram Locatorを直接扱わない。

## 33. Cache Architecture

### L1

Process memory。小さなmetadata/hot object segmentのみ。

### L2

NVMe bounded cache。owner、size、last access、checksumを持つ。

### Rule

- Cache lossでLogical objectを失わない
- Cache corruptionはdiscard/rebuild
- Disk pressure時はserver-core Storage Lifecycle Gateに従う
- unknown/recovery dataをcache扱いで削除しない

## 34. Reconciliation Engine

Comparison sources:

- Operation Ledger
- Durable Registry
- Object Manifest
- Telegram Provider evidence
- Meili Index
- Replica state

Finding examples:

```text
INDEX_MISSING
INDEX_GHOST
LOCATOR_INVALID
TOPIC_STATE_DRIFT
AMBIGUOUS_ACK
ORPHAN_CHUNK
REPLICA_MISSING
CHECKSUM_MISMATCH
CLEANUP_PENDING_TOO_LONG
```

Action:

```text
observe
 -> classify evidence
 -> dry-run repair plan
 -> idempotent repair
 -> verify
 -> close finding
```

破壊RepairはEvidenceなしで実行しない。

## 35. Reindex / Restore

Meili全消失を想定する。

```text
Durable metadata + Telegram locators
 -> deterministic document generator
 -> versioned Meili index
 -> validation
 -> alias/swap
```

Rebuild sourceが無いIndex fieldを正本情報として追加しない。

## 36. Observability

OpenMetrics形式をTargetにする。

Required dimensions:

- accepted / committed / failed
- queue depth / age
- operation state counts
- per-provider/bot/group throughput
- Telegram latency
- 429 count / retry_after
- direct/chunk counts
- upload/download bytes and latency
- L1/L2 hit ratio
- index lag
- DLQ
- reconciliation findings
- replica lag/repair
- topic/group growth
- per-tenant fair-share consumption

LogへToken/Secret/raw credentialを出さない。

## 37. API Error Contract

利用者へ内部例外文字列を直接返さない。

External API error:

```json
{
  "error": {
    "code": "TGS_OBJECT_NOT_FOUND",
    "request_id": "...",
    "retryable": false
  }
}
```

Internal telemetryにはcorrelation id、error class、provider、attemptを残すがSecret/raw payloadを残さない。

## 38. Failure / Recovery Matrix

| Failure | Behavior |
|---|---|
| Meili down | Telegram/object commit継続、INDEX_PENDING、後でreindex |
| Redis down | hot cache/lease degraded。Durable identityは失わない |
| PostgreSQL down | new mutation fail-closed / read cache only policy。Telegramへuntracked writeしない |
| Bot A 429 | cooldown、eligible Bot/Groupへschedule |
| Group degraded | DRAIN/QUARANTINE、new writeを他Groupへ |
| Local Bot API down | Hosted capabilityがpolicy許可ならfallback |
| Telegram ack ambiguous | AMBIGUOUS state、blind duplicate retry禁止 |
| Chunk partial upload | Logical object非表示、rollback/GC |
| Replica corrupt | healthy replicaへread failover + repair |
| Cache corrupt | discard + authorityから再取得 |
| Process restart | Ledger/Registryからresume |

## 39. Security Architecture

- TLS edge
- Control/Data API Scope分離
- Constant-time secret verification where applicable
- Bot Token provider secret isolation
- API key hash/rotation/revoke
- idempotency/replay protection
- request size / path traversal / SSRF protection
- staged file random path
- audit correlation
- provider credentials never in response
- encryption key material never in Telegram/Meili
- Admin destructive action auditable
- Public APIとInternal provider network分離

## 40. Backpressure / Admission

Unlimited total storageは無制限同時実行を意味しない。

Admissionは次を見る。

- queue predicted wait
- provider health
- control DB health
- disk staging pressure
- tenant fair share
- operation class

Rejectではなく可能な範囲で`202 + operation_id`へ切替し、Provider saturationをdurable queueで吸収する。

System integrityを守れない場合だけexplicit retryable errorを返す。

## 41. Bootstrap / API-first Operations

Operatorが手動で必要なのはTelegram platform上のGroup/Bot bootstrapだけ。

受領Input:

```text
logical_group_id -> telegram_chat_id
bot_slot_id -> secret reference
```

以降:

- verify bot rights
- register group
- create topics
- route bind
- activate/drain
- rotate
- reconcile
- reindex
- failover

をAPI化する。

Bot Token実値をGit/Notion/Chatへ貼らない。

## 42. Current v1.5 Compatibility

v1.5 endpointsを即削除しない。

Compatibility layer:

```text
/ingest -> /v1/events adapter
/ingest/bulk -> /v1/events/bulk adapter
/search -> /v1/search adapter
/internal/storage/* -> legacy storage adapter during migration
```

Legacy Manifest v1 / current LocatorはImporterで読み、新規vNext recordへ参照可能にする。

既存Telegram messageを一括物理移動しない。新WriteからvNext routeへ切替する方式を優先する。

## 43. Cutover Architecture

```text
current main runtime (unchanged)
        |
        | vNext development isolated
        v
branch source
 -> unit/contract tests
 -> local integration
 -> TGS-VN-TEST-01 real Telegram E2E
 -> failure injection
 -> benchmark
 -> restore/reindex/reconcile drill
 -> security/license gate
 -> handover
 -> Master approval
 -> canary cutover
 -> verify
 -> full cutover
```

Rollback:

- old main revision保持
- old Bot/Group credentials保持
- old RegistryをvNext開発中に変更しない
- vNext logical stateをold mainへ無理に逆変換しない
- cutover前にrollback conditionを固定

## 44. Test Architecture

### Unit

- state transition
- idempotency
- route selection
- scheduler
- manifest
- hash/integrity
- auth/scope
- tombstone
- cache

### Contract

- Provider contract Hosted/Local
- Control API
- Native Data API
- S3 compatibility matrix
- WebDAV compatibility matrix

### Integration

- Postgres + Redis + Meili
- Local Bot API sidecar
- Hosted Bot API mock

### Real Telegram E2E

`TGS-VN-TEST-01`だけを使用。

Cases:

- Event commit/search
- Object direct/chunk
- download/reconstruct
- delete
- topic rotation
- Group failover
- Bot failover
- 429 cooldown
- ambiguous/failure simulation
- reindex
- reconcile
- replica repair

### Benchmark

- event throughput
- object upload/download
- queue p95/p99
- memory
- disk staging
- cache hit
- per-group/bot pressure

ThresholdはBenchmark前に推測固定しない。

## 45. Implementation Order

### P0 — Correctness/Foundation

1. Provider Interface
2. Durable Control Store schema
3. Operation Ledger + Idempotency
4. Generic Registry / Locator
5. Telegram First Event flow
6. Hierarchical Scheduler foundation
7. Native v1 API + auth
8. Reconciliation core
9. Manifest v2 + Integrity

### P1 — Scale/Commercial

10. Local Bot API sidecar/provider
11. Multi-bot pool
12. Multi-group pool
13. Topic generation/rotation
14. Tenant/Namespace/Credential/Entitlement Control API
15. Object direct/chunk strategy
16. L1/L2 cache + bounded parallel read
17. Replica/failover/self-heal
18. Reindex/restore
19. metrics/health/capabilities

### P2 — Compatibility/Operator

20. S3 Adapter
21. WebDAV Adapter
22. Human Navigation Adapter
23. Rich operator reports
24. SDKs / Presigned access where contract is finalized

P0/P1/P2は品質を落とすMVP分割ではない。依存順序であり、Commercial completion Gateでは採用機能を全て検証する。

## 46. Proposed Source Architecture

Target navigation candidate:

```text
src/
├─ api/
│  ├─ native/
│  ├─ control/
│  └─ admin/
├─ auth/
├─ control-store/
├─ ledger/
├─ registry/
├─ routing/
├─ scheduler/
├─ providers/
│  └─ telegram/
│     ├─ hosted/
│     └─ local/
├─ events/
├─ objects/
├─ manifests/
├─ integrity/
├─ replicas/
├─ search/
├─ reconcile/
├─ cache/
├─ protocols/
│  ├─ s3/
│  └─ webdav/
├─ observability/
├─ operator/
└─ legacy/
```

物理File数は実装時に責務とTest単位で最小化する。空Directory/抽象化だけを先に量産しない。

## 47. Open Decisions — 数値だけ実測待ち

Architectureは本書で固定するが、以下の**Runtime値**はBenchmark/Evidenceで決める。

- Topic rotation message/bytes/age threshold
- Group pressure score weights
- Per-bot/group safety margins
- Worker concurrency
- Cache max bytes / TTL
- Staging disk pressure threshold
- Replica default profile
- Maximum tested object size
- Sync commit wait timeout

これらを推測で設計書へ固定しない。

## 48. Documentation Gate for this design turn

```text
README_UPDATE_REQUIRED=YES
PROJECT_TREE_UPDATE_REQUIRED=YES
DESIGN_DELTA_REQUIRED=YES
SYSTEM_DOCUMENT_REQUIRED=YES
```

理由:

- vNextの主要Design入口をREADMEへ追加する必要あり
- 新規Design/Delta DocumentをSTRUCTURE/DOC_INDEXへ追加する必要あり
- v1.5との差を正式に保持する必要あり
- READMEだけではvNextを引継げない規模のSystem Designである

## 49. Completion Definition

vNextを「完成」と呼ぶ条件:

```text
DESIGN=FINALIZED
SOURCE=IMPLEMENTED
UNIT=PASS
CONTRACT=PASS
INTEGRATION=PASS
REAL_TELEGRAM_E2E=PASS
BENCHMARK=PASS
RECONCILIATION_DRILL=PASS
RESTORE_REINDEX_DRILL=PASS
SECURITY=PASS
LICENSE_REUSE_GATE=PASS
HANDOVER=COMPLETE
MASTER_CUTOVER_APPROVAL=YES
```

Design作成だけでRuntime完成扱いにしない。

## 50. Evidence / Public References

Current TGserver:
- https://github.com/seigo-gace/TGserver

Telegram:
- https://core.telegram.org/bots/api
- https://core.telegram.org/bots/api-changelog
- https://github.com/tdlib/telegram-bot-api

Direct/possible reusable components:
- https://github.com/yagop/node-telegram-bot-api — MIT
- https://github.com/tdlib/telegram-bot-api — BSL-1.0
- https://github.com/tgdrive/teldrive — MIT
- https://github.com/golang-design/tgstore — MIT
- https://github.com/apache/opendal — Apache-2.0

Concept/reference only unless a later license gate changes status:
- https://github.com/aahl/tgnas
- https://github.com/mostafa-binesh/TelegramS3
- https://github.com/realldz/tele-drive
- https://github.com/xxxsen/tgfile
- https://github.com/NonProjects/tgbox — LGPL-2.1, default design-reference only

Related branch documents:
- `docs/VNEXT_TELEGRAM_CAPABILITY_AUDIT_2026-10-02.md`
- `docs/VNEXT_PUBLIC_REFERENCE_SURVEY_2026-10-02.md`
- `docs/VNEXT_ARCHITECTURE_BASELINE.md`
- `docs/VNEXT_COMMERCIAL_API_BASELINE.md`
- `docs/VNEXT_BOOTSTRAP_TOPOLOGY.md`
- `docs/VNEXT_SALES_CONTROL_PLANE_CONTRACT.md`
- `docs/VNEXT_DECISION_LOG_2026-10-02.md`
- `docs/VNEXT_DESIGN_DELTA.md`
