import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../../control/postgres-operation-ledger";
import { CredentialResolver } from "../credential-resolver";
import { ProviderDeliveryError } from "../provider-errors";
import {
  ActiveBotCredentialReferenceLookup,
  HostedBotApiForumTopicCreator,
  PostgresActiveBotCredentialReferenceLookup,
} from "./hosted-forum-topic-creator";

class ScriptedSql implements SqlExecutor {
  readonly calls: Array<{ text: string; params: readonly unknown[] }> = [];
  constructor(private readonly responses: Array<Array<Record<string, unknown>>>) {}
  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    this.calls.push({ text, params });
    const next = this.responses.shift();
    if (!next) throw new Error("UNEXPECTED_SQL_QUERY");
    return { rows: next as T[], rowCount: next.length };
  }
}

class FixedLookup implements ActiveBotCredentialReferenceLookup {
  constructor(private readonly ref = "env:TGS_VNEXT_BOT_A_TOKEN") {}
  async resolve(): Promise<string> { return this.ref; }
}

class FixedCredentials implements CredentialResolver {
  constructor(private readonly token = "test-token") {}
  resolve(): string { return this.token; }
}

const INPUT = {
  providerId: "hosted-primary",
  botSlotId: "bot-a",
  chatId: "-100123",
  topicName: "tenant-route-g1",
};

test("Postgres lookup requires active Hosted provider, active assigned bot and active group", async () => {
  const sql = new ScriptedSql([[{ credential_ref: "env:TGS_VNEXT_BOT_A_TOKEN" }]]);
  const lookup = new PostgresActiveBotCredentialReferenceLookup(sql);
  const ref = await lookup.resolve({
    providerId: "hosted-primary",
    botSlotId: "bot-a",
    chatId: "-100123",
  });
  assert.equal(ref, "env:TGS_VNEXT_BOT_A_TOKEN");
  assert.deepEqual(sql.calls[0].params, ["hosted-primary", "bot-a", "-100123"]);
  assert.match(sql.calls[0].text, /p\.state = 'ACTIVE'/);
  assert.match(sql.calls[0].text, /a\.state = 'ACTIVE'/);
  assert.match(sql.calls[0].text, /g\.state = 'ACTIVE'/);
  assert.match(sql.calls[0].text, /cooldown_until/);
});

test("Postgres lookup fails before Telegram when bot assignment is not eligible", async () => {
  const lookup = new PostgresActiveBotCredentialReferenceLookup(new ScriptedSql([[]]));
  await assert.rejects(
    () => lookup.resolve({ providerId: "hosted", botSlotId: "bot-a", chatId: "-100123" }),
    (error: unknown) => error instanceof ProviderDeliveryError
      && error.code === "TOPIC_CREATE_BOT_NOT_ELIGIBLE"
      && error.certainty === "NOT_COMMITTED",
  );
});

test("Hosted topic creator sends exact chat/name and returns message thread id", async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    });
    return new Response(JSON.stringify({ ok: true, result: { message_thread_id: 88 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const creator = new HostedBotApiForumTopicCreator(
    new FixedLookup(),
    new FixedCredentials(),
    { timeoutMs: 1000, fetchImpl },
  );
  const result = await creator.createForumTopic(INPUT);
  assert.equal(result.messageThreadId, 88);
  assert.equal(calls[0].url, "https://api.telegram.org/bottest-token/createForumTopic");
  assert.deepEqual(calls[0].body, { chat_id: "-100123", name: "tenant-route-g1" });
});

test("Telegram 400 is explicit NOT_COMMITTED while 5xx/network remain ambiguous", async () => {
  const rejected400 = (async () => new Response(JSON.stringify({
    ok: false,
    error_code: 400,
    description: "Bad Request",
  }), { status: 400, headers: { "content-type": "application/json" } })) as typeof fetch;
  const creator400 = new HostedBotApiForumTopicCreator(
    new FixedLookup(), new FixedCredentials(), { timeoutMs: 1000, fetchImpl: rejected400 },
  );
  await assert.rejects(
    () => creator400.createForumTopic(INPUT),
    (error: unknown) => error instanceof ProviderDeliveryError
      && error.code === "TELEGRAM_HTTP_400"
      && error.certainty === "NOT_COMMITTED",
  );

  const rejected500 = (async () => new Response(JSON.stringify({
    ok: false,
    error_code: 500,
    description: "Server Error",
  }), { status: 500, headers: { "content-type": "application/json" } })) as typeof fetch;
  const creator500 = new HostedBotApiForumTopicCreator(
    new FixedLookup(), new FixedCredentials(), { timeoutMs: 1000, fetchImpl: rejected500 },
  );
  await assert.rejects(
    () => creator500.createForumTopic(INPUT),
    (error: unknown) => error instanceof ProviderDeliveryError && error.certainty === "AMBIGUOUS",
  );

  const networkFail = (async () => { throw new Error("lost"); }) as typeof fetch;
  const creatorNetwork = new HostedBotApiForumTopicCreator(
    new FixedLookup(), new FixedCredentials("super-secret-token"), { timeoutMs: 1000, fetchImpl: networkFail },
  );
  await assert.rejects(
    () => creatorNetwork.createForumTopic(INPUT),
    (error: unknown) => error instanceof ProviderDeliveryError
      && error.code === "TELEGRAM_API_UNAVAILABLE"
      && error.certainty === "AMBIGUOUS"
      && String(error).includes("super-secret-token") === false,
  );
});

test("invalid topic receipt is ambiguous and insecure remote HTTP origin is rejected", async () => {
  const invalidReceipt = (async () => new Response(JSON.stringify({
    ok: true,
    result: { message_thread_id: 0 },
  }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
  const creator = new HostedBotApiForumTopicCreator(
    new FixedLookup(), new FixedCredentials(), { timeoutMs: 1000, fetchImpl: invalidReceipt },
  );
  await assert.rejects(
    () => creator.createForumTopic(INPUT),
    (error: unknown) => error instanceof ProviderDeliveryError
      && error.code === "TOPIC_CREATE_RECEIPT_INVALID"
      && error.certainty === "AMBIGUOUS",
  );
  assert.throws(
    () => new HostedBotApiForumTopicCreator(
      new FixedLookup(), new FixedCredentials(), { timeoutMs: 1000, apiOrigin: "http://example.com" },
    ),
    /TELEGRAM_API_ORIGIN_INSECURE/,
  );
});
