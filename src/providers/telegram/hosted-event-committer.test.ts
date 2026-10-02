import test from "node:test";
import assert from "node:assert/strict";
import { ProviderDeliveryError } from "../provider-errors";
import {
  classifyHostedTelegramFailure,
  HostedTelegramEventCommitter,
} from "./hosted-event-committer";
import { LogEntry, RoutingDestination } from "../../types";

const entry: LogEntry = {
  project_id: "P900",
  severity: "info",
  message: "hello",
  timestamp: "2026-10-02T09:00:00.000Z",
};

const destination: RoutingDestination = {
  chatId: "-100900",
  topicId: 77,
  topicName: "P900_info",
};

test("hosted committer returns exact message locator only after Telegram receipt", async () => {
  const calls: Array<[string, number, string]> = [];
  const committer = new HostedTelegramEventCommitter({
    providerId: "hosted",
    botSlotId: "bot-a",
    maxTextLength: 4096,
    async sender(chatId, topicId, text) {
      calls.push([chatId, topicId, text]);
      return 9001;
    },
  });

  const receipt = await committer.commit(entry, destination);
  assert.deepEqual(calls, [["-100900", 77, "hello"]]);
  assert.deepEqual(receipt.locator, {
    providerId: "hosted",
    botSlotId: "bot-a",
    chatId: "-100900",
    messageThreadId: 77,
    messageId: 9001,
  });
});

test("Telegram 4xx response is classified as definitely not committed", async () => {
  const error = {
    response: {
      body: { error_code: 429 },
    },
  };
  const classified = classifyHostedTelegramFailure(error);
  assert.ok(classified instanceof ProviderDeliveryError);
  assert.equal(classified.certainty, "NOT_COMMITTED");
  assert.equal(classified.code, "TELEGRAM_HTTP_429");
});

test("network or 5xx response remains ambiguous", async () => {
  const network = classifyHostedTelegramFailure(new Error("socket reset"));
  assert.equal(network.certainty, "AMBIGUOUS");
  assert.equal(network.code, "TELEGRAM_ACK_UNKNOWN");

  const server = classifyHostedTelegramFailure({
    response: { body: { error_code: 500 } },
  });
  assert.equal(server.certainty, "AMBIGUOUS");
});

test("oversized event is rejected before provider I/O", async () => {
  let calls = 0;
  const committer = new HostedTelegramEventCommitter({
    providerId: "hosted",
    botSlotId: "bot-a",
    maxTextLength: 4,
    async sender() {
      calls += 1;
      return 1;
    },
  });

  await assert.rejects(
    () => committer.commit({ ...entry, message: "12345" }, destination),
    (error: unknown) => {
      assert.ok(error instanceof ProviderDeliveryError);
      assert.equal(error.certainty, "NOT_COMMITTED");
      assert.equal(error.code, "EVENT_TEXT_REQUIRES_MULTIPART");
      return true;
    },
  );
  assert.equal(calls, 0);
});

test("invalid success receipt is ambiguous instead of retryable", async () => {
  const committer = new HostedTelegramEventCommitter({
    providerId: "hosted",
    botSlotId: "bot-a",
    maxTextLength: 4096,
    async sender() {
      return 0;
    },
  });

  await assert.rejects(
    () => committer.commit(entry, destination),
    (error: unknown) => {
      assert.ok(error instanceof ProviderDeliveryError);
      assert.equal(error.certainty, "AMBIGUOUS");
      assert.equal(error.code, "TELEGRAM_RECEIPT_INVALID");
      return true;
    },
  );
});
