# TGS vNext — External Sales / Control Plane Contract

Status: DRAFT / boundary fixed, endpoint schema pending
Date: 2026-10-02 JST
Branch: `feat/tgserver-vnext-capability-20261002`

## 1. Fixed boundary

The commercial purchase/sales entry point is an external Application / Sales Control Plane.

TGserver does not own:

- storefront UI
- checkout flow
- price display or price calculation
- payment processor integration
- tax/invoice settlement
- subscription payment collection
- Consumer-specific account screens

TGserver owns generic post-purchase service provisioning and durable service state required to deliver the purchased TGserver capability.

## 2. Commercial flow

```text
Customer
  -> External App / Sales Control Plane
  -> payment/subscription decision
  -> authorized TGserver Control API
  -> tenant / namespace / credential / entitlement / route provisioning
  -> TGserver Data API
  -> Telegram-backed infrastructure
```

The external sales channel is authoritative for commercial payment success/failure. TGserver is authoritative only for its own provisioned service state.

## 3. Generic provisioning resources

Candidate generic resources:

```text
POST   /v1/control/tenants
GET    /v1/control/tenants/:id
POST   /v1/control/tenants/:id/activate
POST   /v1/control/tenants/:id/suspend
POST   /v1/control/tenants/:id/resume
POST   /v1/control/tenants/:id/revoke

POST   /v1/control/namespaces
GET    /v1/control/namespaces/:id

POST   /v1/control/credentials
POST   /v1/control/credentials/:id/rotate
POST   /v1/control/credentials/:id/revoke

PUT    /v1/control/entitlements/:tenantId
GET    /v1/control/entitlements/:tenantId

POST   /v1/control/routes/allocate
GET    /v1/control/routes/:id
```

Exact names are not final. The required capability is fixed: authorized external control planes can provision and change service state without Telegram-admin manual work after bootstrap resources exist.

## 4. Entitlement model

Storage commercial contract is flat-rate monthly / annual and unlimited.

TGserver entitlement is therefore not a byte quota. Candidate generic state:

```text
ACTIVE
SUSPENDED
REVOKED
```

Optional commercial metadata accepted from the external control plane may include:

```text
external_subscription_ref
term = monthly | annual
service_tier
valid_from
valid_until
```

TGserver must not derive a bill from stored bytes, request count, transfer bytes or search count.

## 5. Tenant isolation

A customer purchase does not create one Telegram Group per customer.

```text
Tenant A -> logical namespaces/routes/topics
Tenant B -> logical namespaces/routes/topics
Tenant C -> logical namespaces/routes/topics
               ↓
      shared TGserver group pools
```

Isolation is enforced by TGserver tenant/namespace authorization and routing metadata. Telegram physical groups are infrastructure shards, not customer product boundaries.

## 6. Credential delivery

Two use modes are supported generically:

1. Managed product mode: external Application keeps the TGserver credential server-side and customers never see it.
2. API product mode: external Application sells TGserver API access and presents a tenant-scoped credential after provisioning.

TGserver stores only secure credential verifiers/hashes where possible and never exposes provider bot secrets.

## 7. Idempotency and reconciliation

Sales/control calls must support safe retries. External payment callbacks may be duplicated or reordered.

Therefore mutating provisioning calls require idempotency/correlation data, for example:

```text
Idempotency-Key
external_order_ref
external_subscription_ref
correlation_id
```

TGserver must return the existing provisioned state for a repeated equivalent request rather than creating duplicate tenants/namespaces/credentials/routes.

## 8. Lifecycle semantics

Commercial policy such as cancellation retention duration is not hardcoded in TGserver core.

TGserver exposes generic lifecycle states/actions that an authorized external control plane can choose:

- activate
- suspend writes
- resume
- read-only transition when adopted by product policy
- revoke credentials
- tombstone/delete through an explicitly authorized lifecycle request

Retention timing and customer-facing wording remain outside TGserver unless later adopted as a generic commercial profile.

## 9. Security

Control APIs are more privileged than ordinary data APIs.

Required baseline:

- separate control-plane scopes/credentials
- TLS
- replay/idempotency protection
- audit correlation
- no provider bot token exposure
- no raw secret material in logs/search/Notion/Git
- explicit tenant target on privileged mutation
- fail-closed authorization
- destructive operations auditable and evidence-bearing

## 10. Future sales channels

Although the first commercial sales entry point is the external Application, the TGserver contract must remain channel-neutral. A future second storefront, reseller, CLI/admin portal or partner system must be able to call the same generic Control API without TGserver code forks.

## 11. Current status

- sales entry point external Application: FIXED
- TGserver checkout/payment ownership: NO
- post-purchase generic provisioning API: REQUIRED
- unlimited monthly/annual entitlement: FIXED
- endpoint naming/schema: DRAFT
- implementation: NOT STARTED
- main/runtime change: NONE
