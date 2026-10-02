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

| Logical ID | Purpose | Initial state |
|---|---|---|
| `TGS-VN-OPS-01` | TGserver internal control, audit, reconciliation, DLQ/recovery reports | ACTIVE |
| `TGS-VN-EVENT-01` | generic text/event/log delivery | ACTIVE |
| `TGS-VN-OBJECT-01` | generic object/file primary storage | ACTIVE |
| `TGS-VN-REPLICA-01` | optional replica/recovery target | ACTIVE |
| `TGS-VN-TEST-01` | vNext E2E, destructive verification, benchmark | TEST_ONLY |
| `TGS-VN-SPARE-01` | unassigned hot spare capacity | STANDBY |
| `TGS-VN-SPARE-02` | unassigned hot spare capacity | STANDBY |

### 3.1 Created Telegram resources / observed chat IDs

As of 2026-10-02 22:34 JST, Master reported the following Telegram supergroups as created. These are bootstrap evidence and are not yet an activation result. Forum state, Bot A/B membership and administrator capabilities must be verified separately before Registry activation.

| Logical ID | Telegram chat ID | Bootstrap state |
|---|---:|---|
| `TGS-VN-OPS-01` | `-1004328917736` | CREATED / VERIFY_PENDING |
| `TGS-VN-EVENT-01` | `-1003921210114` | CREATED / VERIFY_PENDING |
| `TGS-VN-OBJECT-01` | `-1003909135302` | CREATED / VERIFY_PENDING |
| `TGS-VN-REPLICA-01` | `-1003910948105` | CREATED / VERIFY_PENDING |
| `TGS-VN-TEST-01` | `-1003904182050` | CREATED / VERIFY_PENDING |
| `TGS-VN-SPARE-01` | `-1004355477290` | CREATED / VERIFY_PENDING |
| `TGS-VN-SPARE-02` | `-1004422263579` | CREATED / VERIFY_PENDING |

Why separate groups:

- Telegram rate/flood control has destination/chat dimensions; object traffic must not starve event/control traffic.
- destructive E2E must not touch production-like data groups.
- replica/recovery should not share the same physical destination as the primary object lane.
- two empty spares allow immediate rebalance/rotation when a group is degraded or a pool needs expansion.

The group names are operator-facing labels only. Registry IDs and `chat_id` are authoritative.

## 4. Initial bot topology

During vNext development, keep the current main bot unchanged.

Provision **two new vNext bots**:

| Logical ID | Role |
|---|---|
| `TGS-VN-BOT-A` | primary vNext provider identity |
| `TGS-VN-BOT-B` | secondary/failover + multi-bot scheduling verification |

Both bots should be administrators in all seven vNext groups with only the rights required by TGserver operations (send/post messages or documents, manage forum topics where required, delete messages for cleanup/rollback, and any explicitly adopted pin/tag rights).

Rationale:

- two bots are sufficient to implement and test bot-pool selection, health, cooldown and failover without disturbing current main.
- initial seven-group aggregate traffic does not justify an arbitrary larger bot count before benchmark evidence.
- bot slots must be dynamically extensible through API/config; additional bots are added when measured global-bot pressure, 429/flood-wait, queue delay or availability objectives justify them.

After controlled cutover, the old main bot may be retained as an additional standby only after explicit migration/credential review. It is not counted as a vNext development dependency.

## 5. Required bootstrap input from operator

For each of the seven groups TGserver needs:

```text
logical_group_id
telegram_chat_id
forum_enabled=true
```

For each new bot TGserver needs the secret token through the secret-management path; token values must never be stored in Git, Notion, Meili, normal logs or API responses.

TGserver API stores/reports only a bot slot ID and credential reference, never the raw token.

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

## 7. Group registration result

On successful group registration, TGserver returns a stable record similar to:

```json
{
  "group_id": "TGS-VN-OBJECT-01",
  "chat_id": "-1001234567890",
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
