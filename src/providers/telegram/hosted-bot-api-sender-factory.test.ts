import test from "node:test";
import assert from "node:assert/strict";
import { ProviderDeliveryError } from "../provider-errors";
import { EligibleBotSlot } from "../provider-registry";
import { classifyHostedTelegramFailure } from "./hosted-event-committer";
import {
  createHostedBotApiSenderFactory,
  TelegramBotApiHttpError,
  TelegramBotApiTransportError,
} from "./hosted-bot-api-sender-factory";

function slot(overrides: Partial<EligibleBotSlot> = {}): EligibleBotSlot {
  return {
    botSlotId: "bot-a",
    providerId: "hosted-primary",
    providerMode: "HOSTED_BOT_API",
    credentialRef: "env:TGS_VNEXT_BOT_A_TOKEN",
    capabilities: { schemaVersion: 1, supportsTopicManagement: true },
    capabilityRevision: 1,
    ...overrides,
  };
}

test("hosted sender posts to exact chat/topic and returns Telegram message id", async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 4321 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const factory = createHostedBotApiSenderFactory({ timeoutMs: 1000, fetchImpl });
  const sender = await factory("token-value", slot());
  const messageId = await sender("-100123", 77, "hello");

  assert.equal(messageId, 4321);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.telegram.org/bottoken-value/sendMessage");
  assert.deepEqual(calls[0].body, {
    chat_id: "-100123",
    message_thread_id: 77,
    text: "hello",
  });
});

test("Telegram 429 preserves retry_after in the existing provider classifier", async () => {
  const fetchImpl = (async () => new Response(JSON.stringify({
    ok: false,
    error_code: 429,
    description: "Too Many Requests",
    parameters: { retry_after: 7 },
  }), { status: 429, headers: { "content-type": "application/json" } })) as typeof fetch;

  const sender = await createHostedBotApiSenderFactory({ timeoutMs: 1000, fetchImpl })("token", slot());
  let caught: unknown;
  try {
    await sender("-100123", 77, "hello");
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof TelegramBotApiHttpError);
  const classified = classifyHostedTelegramFailure(caught);
  assert.ok(classified instanceof ProviderDeliveryError);
  assert.equal(classified.code, "TELEGRAM_HTTP_429");
  assert.equal(classified.certainty, "NOT_COMMITTED");
  assert.equal(classified.retryAfterMs, 7000);
});

test("network errors remain ambiguous and never expose Bot token", async () => {
  const fetchImpl = (async () => {
    throw new Error("socket reset");
  }) as typeof fetch;
  const sender = await createHostedBotApiSenderFactory({ timeoutMs: 1000, fetchImpl })("super-secret-token", slot());

  let caught: unknown;
  try {
    await sender("-100123", 77, "hello");
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof TelegramBotApiTransportError);
  assert.equal(caught.code, "TELEGRAM_API_UNAVAILABLE");
  assert.equal(String(caught).includes("super-secret-token"), false);
  const classified = classifyHostedTelegramFailure(caught);
  assert.equal(classified.certainty, "AMBIGUOUS");
});

test("malformed success receipt is treated as ambiguous transport evidence", async () => {
  const fetchImpl = (async () => new Response(JSON.stringify({
    ok: true,
    result: { message_id: 0 },
  }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
  const sender = await createHostedBotApiSenderFactory({ timeoutMs: 1000, fetchImpl })("token", slot());

  await assert.rejects(
    () => sender("-100123", 77, "hello"),
    (error: unknown) => error instanceof TelegramBotApiTransportError
      && error.code === "TELEGRAM_API_RECEIPT_INVALID",
  );
});

test("non-Hosted slots and insecure remote origins fail before secret use", async () => {
  const factory = createHostedBotApiSenderFactory({ timeoutMs: 1000 });
  await assert.rejects(
    async () => await factory("secret", slot({ providerMode: "LOCAL_BOT_API" })),
    /HOSTED_SENDER_PROVIDER_MODE_UNSUPPORTED/,
  );
  assert.throws(
    () => createHostedBotApiSenderFactory({ timeoutMs: 1000, apiOrigin: "http://example.com" }),
    /TELEGRAM_API_ORIGIN_INSECURE/,
  );
});
