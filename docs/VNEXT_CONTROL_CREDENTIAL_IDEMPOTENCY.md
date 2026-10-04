# TGserver vNext — Control Credential Idempotency

Status: SOURCE-VERIFIED
Date: 2026-10-03 JST
Branch: `feat/tgserver-vnext-capability-20261002`

## Problem

Credential issuance originally generated a new random credential and one-time secret for every request. If the database commit succeeded but the HTTP response was lost, an external Control Plane could not know whether the mutation committed. Blind retry could therefore create an unknown additional ACTIVE credential.

## Fixed contract

`POST /v1/control/credentials` requires an `Idempotency-Key` for issuance.

For one Tenant/Namespace scope:

- same idempotency key + same normalized scope set -> returns the same credential identity and the same token
- same idempotency key + different request payload -> rejected with an idempotency conflict
- revoked/quarantined credential is never reactivated by replay
- raw idempotency key and raw token are not persisted
- durable store keeps request hash / keyed idempotency digest / credential verifier only
- token material is deterministically derived from server-side secret material and the durable idempotent issuance identity so a response-loss replay is recoverable after process restart

This closes the unknown-active-credential multiplication risk while preserving one credential per equivalent issuance request.

## Verification

Source HEAD `5b81bed2994669486f71f281971fab0092e3279d` passed TGS CI #196, including Unit/Contract/Regression and ephemeral PostgreSQL integration.

Real PostgreSQL verification covers:

- replay from a new service instance -> same token / same credential / one durable row
- same key with different scopes -> conflict
- replay after revoke -> no reactivation

## Safety

This Source change does not provision a Production credential, activate a Route, run a Production migration, deploy, or switch runtime traffic.
