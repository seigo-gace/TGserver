# TGserver vNext — Bot Credential Runtime Wiring

Status: IMPLEMENTED FOUNDATION / runtime transport still gated
Date: 2026-10-02 JST
Branch: `feat/tgserver-vnext-capability-20261002`

## Purpose

Connect the durable Provider/Bot Registry `credential_ref` to runtime-only secret resolution without storing raw Telegram Bot Tokens, environment-variable names selected by database state, or secret values in PostgreSQL, Git, logs, Notion, locators, or public API responses.

## Isolated vNext Bot identities

- `TGS-VN-BOT-A` — Primary Hosted Bot API slot
  - credential ref: `tg-vnext-bot-a`
  - runtime-only environment binding: `TGS_VNEXT_BOT_A_TOKEN`
- `TGS-VN-BOT-B` — Secondary / failover / parallel-verification Hosted Bot API slot
  - credential ref: `tg-vnext-bot-b`
  - runtime-only environment binding: `TGS_VNEXT_BOT_B_TOKEN`

The real values are server-local secrets. `.env.example` declares only empty secret variable names and documents the logical-ref mapping.

## Runtime contract

`Provider/Bot Registry`
→ returns eligible `bot_slot_id + provider_mode + logical credential_ref`
→ `EnvironmentCredentialResolver`
→ resolves the logical ref through an explicit runtime-owned binding map
→ binding selects an approved environment variable
→ `HostedBotApiTextSenderResolver` / Object transport resolver
→ passes the secret only to the concrete transport factory
→ Telegram commit
→ durable evidence / Operation Ledger commit

The durable registry never receives the raw secret or an arbitrary environment-variable selector. A database value such as `DATABASE_URL` or `env:DATABASE_URL` cannot cause the resolver to read that environment variable.

Default bindings:

```text
tg-vnext-bot-a -> TGS_VNEXT_BOT_A_TOKEN
tg-vnext-bot-b -> TGS_VNEXT_BOT_B_TOKEN
```

## Source

- `src/providers/credential-resolver.ts`
- `src/providers/credential-resolver.test.ts`
- `src/providers/telegram/hosted-bot-sender-resolver.ts`
- `src/providers/telegram/hosted-bot-sender-resolver.test.ts`
- `src/providers/telegram/hosted-object-transport-resolver.ts`
- `src/providers/telegram/provider-pool-event-committer.ts`

## Safety rules

- unsupported or unbound logical credential refs fail closed;
- durable `credential_ref` cannot choose an arbitrary process environment variable;
- missing environment secret fails before provider I/O;
- Local Bot API slots are not accepted by the Hosted sender resolver;
- raw secret values are never persisted or included in error codes;
- disabled vNext runtime remains lazy and does not resolve credentials;
- changing the secret store implementation later must use the `CredentialResolver` contract rather than changing Provider domain logic.

## Server evidence on 2026-10-02

Master registered both isolated Bot tokens in the TGserver server-local `.env` and verified each token directly with Telegram `getMe`.

Verified Bot usernames:

- `@TGS_VN_BOT_A_bot`
- `@TGS_VN_BOT_B_bot`

Legacy `TELEGRAM_BOT_TOKEN` remained unchanged. No deploy, restart, runtime switch, main merge, Group mutation, or vNext Telegram send was performed by that registration step.

## Verification boundary

Source/unit CI verifies logical credential-ref resolution and the Hosted sender/object transport boundaries using injected fake credentials/transports. Real Telegram vNext send/E2E remains a separate isolated-runtime verification step and has not been promoted to production traffic.
