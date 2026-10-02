import test from "node:test";
import assert from "node:assert/strict";
import { TelegramLocator } from "../../control/operation-ledger";
import { VNextEventEntry } from "../../ingest/vnext-event";
import { RoutingDestination } from "../../types";
import { ProviderDeliveryError } from "../provider-errors";
import { ProviderReceiptStore } from "../provider-receipt-store";
import {
  classifyHostedTelegramFailure,
  HostedTelegramEventCommitter,
} from "./hosted-event-committer";

const entry: VNextEventEntry = {
  severity: "info",
  message: "hello",
  timestamp: "2026-10-02T09:00:00.000Z",
};

const destination: RoutingDestination = {
  chatId: "-100900",
  topicId: 77,
  topicName: "route-x#g2",
};

class MemoryReceipts implements ProviderReceiptStore {
  readonly records = new Map<string, TelegramLocator>();

  async record(operationId: string, locator: TelegramLocator): Promise<void> {
    this.records.set(operationId, { ...locator });
  }

  async get(operationId: string): Promise<TelegramLocator | null> {
    return this.records.get(operationId) ?? null;
  }
}

function context() {
  return { operationId: "11111111-1111-4111-8111-111111111111" };
}

test("hosted committer journals exact locator before returning success", async () => {
  const calls: Array<[string, number, string]> = [];
  const receipts = new MemoryReceipts();
  const committer = new HostedTelegramEventCommitter({
    providerId: "hosted",
    botSlotId: "bot-a",
    maxTextLength: 4096,
    receipts,
    async sender(chatId, topicId, text) {
      calls.push([chatId, topicId, text]);
      return 9001;
    },
  });

  const receipt = await committer.commit(entry, destination, context());
  assert.deepEqual(calls, [["-100900", 77, "hello"]]);
  assert.deepEqual(receipt.locator, {
    providerId: "hosted",
    botSlotId: "bot-a",
    chatId: "-100900",
    messageThreadId: 77,
    messageId: 9001,
  });
  assert.deepEqual(await receipts.get(context().operationId), receipt.locator);
});

test("Telegram 429 preserves provider retry-after as definitely not committed", async () => {
  const error = {
    response: {
      body: {
        error_code: 429,
        parameters: { retry_after: 7 },
      },
    },
  };
  const classified = classifyHostedTelegramFailure(error);
  assert.ok(classified instanceof ProviderDeliveryError);
  assert.equal(classified.certainty, "NOT_COMMITTED");
  assert.equal(classified.code, "TELEGRAM_HTTP_429");
  assert.equal(classified.retryAfterMs, 7000);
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
    receipts: new MemoryReceipts(),
    async sender() {
      calls += 1;
      return 1;
    },
  });

  await assert.rejects(
    () => committer.commit({ ...entry, message: "12345" }, destination, context()),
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
    receipts: new MemoryReceipts(),
    async sender() {
      return 0;
    },
  });

  await assert.rejects(
    () => committer.commit(entry, destination, context()),
    (error: unknown) => {
      assert.ok(error instanceof ProviderDeliveryError);
      assert.equal(error.certainty, "AMBIGUOUS");
      assert.equal(error.code, "TELEGRAM_RECEIPT_INVALID");
      return true;
    },
  );
});

test("receipt persistence failure after Telegram success is ambiguous", async () => {
  const receipts: ProviderReceiptStore = {
    async record() {
      throw new Error("db unavailable");
    },
    async get() {
      return null;
    },
  };
  const committer = new HostedTelegramEventCommitter({
    providerId: "hosted",
    botSlotId: "bot-a",
    maxTextLength: 4096,
    receipts,
    async sender() {
      return 9001;
    },
  });

  await assert.rejects(
    () => committer.commit(entry, destination, context()),
    (error: unknown) => {
      assert.ok(error instanceof ProviderDeliveryError);
      assert.equal(error.certainty, "AMBIGUOUS");
      assert.equal(error.code, "PROVIDER_RECEIPT_PERSIST_FAILED");
      return true;
    },
  );
});
