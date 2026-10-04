import test from "node:test";
import assert from "node:assert/strict";
import { EligibleBotSlot } from "../provider-registry";
import { TelegramBotApiTransportError } from "./hosted-bot-api-sender-factory";
import { createHostedTelegramObjectTransport } from "./hosted-object-transport";

const slot: EligibleBotSlot = {
  botSlotId: "bot-a",
  providerId: "hosted",
  providerMode: "HOSTED_BOT_API",
  credentialRef: "tg-vnext-bot-a",
  capabilities: {
    schemaVersion: 1,
    maxUploadBytes: 10,
    maxDownloadBytes: 10,
  },
  capabilityRevision: 1,
};

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("hosted object transport uploads document and returns exact Telegram locator", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return json({
      ok: true,
      result: {
        message_id: 901,
        document: { file_id: "file-1", file_unique_id: "unique-1" },
      },
    });
  }) as typeof fetch;
  const transport = createHostedTelegramObjectTransport("secret-token", slot, {
    timeoutMs: 1000,
    apiOrigin: "https://api.telegram.test",
    fetchImpl,
  });
  const locator = await transport.upload({
    chatId: "-1001",
    topicId: 77,
    bytes: Buffer.from("abc"),
    fileName: "chunk.bin",
  });
  assert.deepEqual(locator, {
    providerId: "hosted",
    botSlotId: "bot-a",
    chatId: "-1001",
    messageThreadId: 77,
    messageId: 901,
    fileId: "file-1",
    fileUniqueId: "unique-1",
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.endsWith("/sendDocument"), true);
  assert.equal(calls[0].init?.body instanceof FormData, true);
});

test("provider upload capability is enforced before Telegram mutation", async () => {
  let called = false;
  const fetchImpl = (async () => {
    called = true;
    return json({ ok: true });
  }) as typeof fetch;
  const transport = createHostedTelegramObjectTransport("secret-token", slot, {
    timeoutMs: 1000,
    fetchImpl,
  });
  await assert.rejects(
    transport.upload({
      chatId: "-1001",
      topicId: 77,
      bytes: Buffer.alloc(11),
      fileName: "too-large.bin",
    }),
    /OBJECT_UPLOAD_EXCEEDS_PROVIDER_CAPABILITY/,
  );
  assert.equal(called, false);
});

test("hosted object transport downloads through getFile and enforces verified capability", async () => {
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/getFile")) {
      return json({ ok: true, result: { file_path: "documents/file_1.bin", file_size: 3 } });
    }
    return new Response(Buffer.from("abc"), {
      status: 200,
      headers: { "content-length": "3" },
    });
  }) as typeof fetch;
  const transport = createHostedTelegramObjectTransport("secret-token", slot, {
    timeoutMs: 1000,
    apiOrigin: "https://api.telegram.test",
    fetchImpl,
  });
  assert.equal((await transport.download("file-1")).toString(), "abc");
  assert.equal(calls[0].endsWith("/getFile"), true);
  assert.equal(calls[1].includes("/file/botsecret-token/documents/file_1.bin"), true);
});

test("hosted object transport deletes exact Telegram message", async () => {
  let payload: Record<string, unknown> | undefined;
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return json({ ok: true, result: true });
  }) as typeof fetch;
  const transport = createHostedTelegramObjectTransport("secret-token", slot, {
    timeoutMs: 1000,
    fetchImpl,
  });
  await transport.delete("-1001", 901);
  assert.deepEqual(payload, { chat_id: "-1001", message_id: 901 });
});

test("transport failures do not place Bot token in thrown error message", async () => {
  const fetchImpl = (async () => { throw new Error("network down"); }) as typeof fetch;
  const transport = createHostedTelegramObjectTransport("super-secret-token", slot, {
    timeoutMs: 1000,
    fetchImpl,
  });
  await assert.rejects(
    transport.download("file-1"),
    (error: unknown) => {
      assert.equal(error instanceof TelegramBotApiTransportError, true);
      assert.equal(String(error).includes("super-secret-token"), false);
      return true;
    },
  );
});
