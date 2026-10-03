# TGS vNext — API-first Bootstrap Topology

Status: DRAFT / implementation contract candidate
Date: 2026-10-02 JST
Branch: `feat/tgserver-vnext-capability-20261002`

## 1. Principle

TGserver vNext is API-first. After Telegram supergroups and bot identities exist, routine provisioning, registration, verification, topic lifecycle, routing, placement, rotation, reconciliation, search/index control, provider health, bot-pool control and failover must be executable through authenticated TGserver APIs.

No Consumer-specific business model is embedded in TGserver.

Telegram platform boundary: a bot cannot create a new supergroup/channel. Group creation is an external bootstrap action. Once a forum supergroup exists and the bot has the required administrator rights, topic lifecycle and TGserver configuration are automated through TGserver.

## 2. Consumer requirement abstraction

Requirements previously observed from downstream consumers are retained only as generic primitives:

- one logical owner/namespace can map to multiple topics/generations
- a route can grow without changing the caller contract
- exact Telegram location is represented by a structured locator
- `chat_id + message_id` is the minimum exact message identity
- caller metadata/tags are opaque to TGserver except generic scheduling/search fields
- multiple group pools are supported
- file/object and event/text traffic can be isolated
- search/index remains separate from Telegram physical placement
- all routable resources are addressable through API rather than hardcoded Consumer logic

## 3. Initial vNext group topology

Create seven new Telegram forum supergroups for vNext. Current main/runtime groups remain untouched during development.

| Logical key | Purpose | Initial lifecycle | Usage policy |
|---|---|---|---|
| `TGS-VN-OPS-01` | TGserver internal control, audit, reconciliation, DLQ/recovery reports | ACTIVE | CONTROL |
| `TGS-VN-EVENT-01` | generic text/event/log delivery | ACTIVE | EVENT |
| `TGS-VN-OBJECT-01` | generic object/file primary storage | ACTIVE | OBJECT_PRIMARY |
| `TGS-VN-REPLICA-01` | optional replica/recovery target | ACTIVE | REPLICA_RECOVERY |
| `TGS-VN-TEST-01` | vNext E2E, destructive verification, benchmark | ACTIVE | TEST_ONLY |
| `TGS-VN-SPARE-01` | unassigned hot spare capacity | STANDBY | UNASSIGNED_SPARE |
| `TGS-VN-SPARE-02` | unassigned hot spare capacity | STANDBY | UNASSIGNED_SPARE |

`TEST_ONLY` is a usage policy, not a lifecycle state. Durable group lifecycle remains one of the Registry states such as `VERIFYING`, `ACTIVE`, `STANDBY`, `DRAINING`, `READ_ONLY`, `RETIRED`, or `QUARANTINED`.

### 3.1 Created and verified Telegram resources

As of 2026-10-02 23:24 JST, all seven isolated vNext Telegram supergroups exist and were verified read-only through both vNext Bot identities.

| Logical key | Telegram chat ID | Bootstrap state |
|---|---:|---|
| `TGS-VN-OPS-01` | `-1004328917736` | CREATED / VERIFIED |
| `TGS-VN-EVENT-01` | `-1003921210114` | CREATED / VERIFIED |
| `TGS-VN-OBJECT-01` | `-1003909135302` | CREATED / VERIFIED |
| `TGS-VN-REPLICA-01` | `-1003910948105` | CREATED / VERIFIED |
| `TGS-VN-TEST-01` | `-1003904182050` | CREATED / VERIFIED |
| `TGS-VN-SPARE-01` | `-1004355477290` | CREATED / VERIFIED |
| `TGS-VN-SPARE-02` | `-1004422263579` | CREATED / VERIFIED |

Verification evidence for every Bot×Group binding:

- group title exact match: PASS
- forum enabled: PASS
- Bot administrator: PASS
- `can_manage_topics`: PASS
- `can_delete_messages`: PASS
- Bot A identity: `@TGS_VN_BOT_A_bot` / Telegram Bot ID `8801764661`
- Bot B identity: `@TGS_VN_BOT_B_bot` / Telegram Bot ID `8199241049`
- expected bindings: 14
- verified bindings: 14
- verification command performed no Telegram mutation

This verification proves bootstrap reachability and required administrator rights. It does **not** by itself mean the Control Store Registry is populated, routes are active, vNext runtime is enabled, or production traffic is using these groups.

Why separate groups:

- Telegram rate/flood control has destination/chat dimensions; object traffic must not starve event/control traffic.
- destructive E2E must not touch production-like data groups.
- replica/recovery should not share the same physical destination as the primary object lane.
- two empty spares allow immediate rebalance/rotation when a group is degraded or a pool needs expansion.

The group names are operator-facing stable logical keys. PostgreSQL uses a separate UUID `group_id`; `group_key` and `telegram_chat_id` provide stable bootstrap identity.

## 4. Initial bot topology

During vNext development, keep the current main bot unchanged.

Provision **two new vNext bots**:

| Logical ID | Telegram identity | Role |
|---|---|---|
| `TGS-VN-BOT-A` | `@TGS_VN_BOT_A_bot` | primary vNext provider identity |
| `TGS-VN-BOT-B` | `@TGS_VN_BOT_B_bot` | secondary/failover + multi-bot scheduling verification |

Both bots are verified as administrators in all seven vNext groups with forum-topic management and delete-message rights required by the current bootstrap contract.

Rationale:

- two bots are sufficient to implement and test bot-pool selection, health, cooldown and failover without disturbing current main.
- initial seven-group aggregate traffic does not justify an arbitrary larger bot count before benchmark evidence.
- bot slots must be dynamically extensible through API/config; additional bots are added when measured global-bot pressure, 429/flood-wait, queue delay or availability objectives justify them.

After controlled cutover, the old main bot may be retained as an additional standby only after explicit migration/credential review. It is not counted as a vNext development dependency.

## 5. Required bootstrap input from operator

For each of the seven groups TGserver needs:

```text
group_key
telegram_chat_id
forum_enabled=true
```

`migrations/0006_vnext_group_catalog.sql` adds the durable `group_key` identity and enforces one Registry group per Telegram `chat_id`. `PostgresGroupCatalog` performs idempotent Pool/Group registration and explicit activation without embedding the seven concrete resources into Core logic.

For each new bot TGserver needs the secret token through the secret-management path; token values must never be stored in Git, Notion, Meili, normal logs or API responses.

TGserver API stores/reports only a bot slot ID and logical credential reference, never the raw token or an environment-variable selector.

Current vNext credential references:

```text
TGS-VN-BOT-A -> tg-vnext-bot-a -> runtime binding TGS_VNEXT_BOT_A_TOKEN
TGS-VN-BOT-B -> tg-vnext-bot-b -> runtime binding TGS_VNEXT_BOT_B_TOKEN
```

Only the runtime-owned binding map knows the environment-variable names. Durable Registry values cannot select arbitrary process environment variables. The secret values themselves remain outside Git/Notion/Registry.

`VNextBootstrapRegistrar` accepts generic Provider/Bot/Pool/Group plans, validates all logical references before mutation, and registers Pools/Groups only in `VERIFYING`. It does **not** activate Providers, Bots, Pools, Groups, Routes, or traffic. Concrete Pool mapping remains caller/Control-Plane input and is not hardcoded from the seven operator labels.

## 6. API-first management surface

Candidate admin resources:

```text
POST   /v1/admin/providers
GET    /v1/admin/providers
POST   /v1/admin/bots
GET    /v1/admin/bots
POST   /v1/admin/groups/register
GET    /v1/admin/groups
POST   /v1/admin/groups/:id/verify
POST   /v1/admin/groups/:id/activate
POST   /v1/admin/groups/:id/drain
POST   /v1/admin/groups/:id/standby
POST   /v1/admin/groups/:id/quarantine
POST   /v1/admin/topics
GET    /v1/admin/topics
POST   /v1/admin/topics/:id/seal
POST   /v1/admin/topics/:id/reopen
POST   /v1/admin/routes
PATCH  /v1/admin/routes/:id
POST   /v1/admin/routes/:id/rotate
POST   /v1/admin/reconcile
POST   /v1/admin/reindex
POST   /v1/admin/failover
GET    /v1/capabilities
GET    /v1/health
GET    /v1/ready
GET    /v1/live
```

API behavior requirements:

- all mutating calls are authenticated, scoped, audited and idempotent where retry is plausible
- API can verify Telegram chat reachability and required bot rights before activation
- API can create/manage forum topics after the group exists
- API can assign group pools and route bindings without code changes
- API can add/remove bot slots without code changes
- API can expose structured IDs and state but never secrets
- destructive operations support dry-run or explicit evidence where practical

Current Source now has a guarded canonical `/v1` router aggregator plus safe `/health`, `/ready`, `/live`, and `/capabilities` source surfaces. The router is still default-OFF through the isolated runtime gate and is not mounted into the production server entrypoint.

## 7. Group registration result

On successful group registration, TGserver returns a stable record similar to:

```json
{
  "group_id": "8ec5fc6e-2c6b-4dc9-a6c5-44b1ea117e26",
  "group_key": "TGS-VN-OBJECT-01",
  "chat_id": "-1003909135302",
  "state": "ACTIVE",
  "forum_enabled": true,
  "verified_bots": ["TGS-VN-BOT-A", "TGS-VN-BOT-B"],
  "capabilities": {
    "send": true,
    "delete": true,
    "manage_topics": true
  }
}
```

Raw Telegram IDs remain visible to authorized admin/debug APIs because they are needed for bootstrap and incident recovery. Normal data-plane callers use TGserver object/route IDs.

## 8. Scaling rule

Do not pre-provision an arbitrary number of bots/groups beyond the initial topology.

Expansion is triggered from measured evidence:

- destination 429/flood-wait rate
- bot/global rate pressure
- queue wait p95/p99
- object/event lane contention
- group/topic message growth
- Telegram/provider health
- replica/recovery backlog

First expansion preference:

1. allocate one of the two spare groups to the pressured pool
2. rotate/seal topics within an existing group when appropriate
3. add a new group when spare capacity is exhausted
4. add a new bot slot when bot-level/global pressure or availability requires it

## 9. Development isolation

Until Master approves cutover:

- current main group IDs are not changed
- current main bot token is not moved or rotated
- vNext groups are isolated
- vNext bots are isolated
- tests use `TGS-VN-TEST-01`
- no production traffic is routed to vNext
- no automatic migration from main is allowed
