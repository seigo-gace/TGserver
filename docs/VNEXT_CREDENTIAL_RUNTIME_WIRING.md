# TGserver vNext — Bot Credential Runtime Wiring

Status: IMPLEMENTED FOUNDATION / runtime transport still gated
Date: 2026-10-02 JST
Branch: `feat/tgserver-vnext-capability-20261002`

## Purpose

Connect the durable Provider/Bot Registry `credential_ref` to runtime-only secret resolution without storing raw Telegram Bot Tokens in PostgreSQL, Git, logs, Notion, locators, or public API responses.

## Isolated vNext Bot identities

- `TGS-VN-BOT-A` — Primary Hosted Bot API slot
  - credential ref: `env:TGS_VNEXT_BOT_A_TOKEN`
- `TGS-VN-BOT-B` — Secondary / failover / parallel-verification Hosted Bot API slot
  - credential ref: `env:TGS_VNEXT_BOT_B_TOKEN`

The real values are server-local secrets. `.env.example` declares only empty variable names and opaque reference mapping.

## Runtime contract

`Provider/Bot Registry`
→ returns eligible `bot_slot_id + provider_mode + credential_ref`
→ `EnvironmentCredentialResolver`
→ resolves only `env:NAME`
→ `HostedBotApiTextSenderResolver`
→ passes the secret to an injected concrete transport factory
→ `ProviderPoolTelegramEventCommitter`
→ Telegram commit
→ durable Provider Receipt
→ Operation Ledger commit

The durable registry never receives the raw secret.

## Source

- `src/providers/credential-resolver.ts`
- `src/providers/credential-resolver.test.ts`
- `src/providers/telegram/hosted-bot-sender-resolver.ts`
- `src/providers/telegram/hosted-bot-sender-resolver.test.ts`
- `src/providers/telegram/provider-pool-event-committer.ts`

## Safety rules

- unsupported credential schemes fail closed;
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

Source/unit CI verifies credential-ref resolution and the Hosted sender boundary using injected fake credentials/transports. Real Telegram vNext send/E2E is still `NOT_EXECUTED` until isolated Forum Groups are bootstrapped and the gated runtime composition is connected.
