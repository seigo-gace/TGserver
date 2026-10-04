# TGserver vNext — PostgreSQL Runtime Boundary

Status: SOURCE-READY / production dependency binding pending
Date: 2026-10-03 JST
Branch: `feat/tgserver-vnext-capability-20261002`

## Purpose

Define the production-facing PostgreSQL lifecycle without letting vNext startup implicitly mutate schema or invent deployment tuning values.

## Fixed behavior

- vNext remains default OFF.
- PostgreSQL config is read only by an explicitly invoked vNext component factory.
- Pool size and connect/idle timeouts are explicit deployment inputs; Core does not hardcode benchmark/tuning guesses.
- one `PostgresPoolAdapter` is shared by SQL stores and the migration runner.
- readiness is read-only (`SELECT 1`).
- schema migration is a separate explicit `migrate()` action and is never performed by constructor/readiness.
- migration execution keeps the existing dedicated-session/advisory-lock/checksum/rollback contract.
- pool shutdown is explicit and idempotent.
- if the `pg` package cannot be loaded, runtime creation fails closed with `VNEXT_PG_PACKAGE_UNAVAILABLE`.

## Current dependency boundary

`src/runtime/vnext-postgres-runtime.ts` contains the concrete Node `pg.Pool` composition boundary through lazy module loading, but the repository package manifest/lockfile does **not yet include `pg`**. This is intentional in the current Source boundary: no Production-ready claim is made until the dependency and lockfile are added and `npm ci` validates them.

Current public npm reference checked on 2026-10-03: `pg` 8.23.x. Package selection must be committed together with the generated lockfile; do not hand-edit an incomplete lock.

## Production mutation boundary

The following remain prohibited without Master approval:

- Production PostgreSQL migration execution
- Production database connection switch
- Control Store population/activation
- Route/Group activation
- Production `/v1` mount
- Deploy/runtime switch
