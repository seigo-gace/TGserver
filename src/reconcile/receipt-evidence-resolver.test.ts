import test from "node:test";
import assert from "node:assert/strict";
import { TelegramLocator } from "../control/operation-ledger";
import { ProviderReceiptStore } from "../providers/provider-receipt-store";
import { ReceiptEvidenceResolver } from "./receipt-evidence-resolver";

const operation = {
  operationId: "11111111-1111-4111-8111-111111111111",
  kind: "EVENT_INGEST" as const,
  scope: { tenantId: "tenant-a", namespaceId: "logs" },
  idempotencyKey: "req-1",
  requestHash: "a".repeat(64),
  state: "AMBIGUOUS_PROVIDER_ACK" as const,
  attemptCount: 1,
  createdAt: "2026-10-02T09:00:00.000Z",
  updatedAt: "2026-10-02T09:01:00.000Z",
};

test("durable provider receipt proves a previously ambiguous commit", async () => {
  const locator: TelegramLocator = {
    providerId: "hosted",
    botSlotId: "bot-a",
    chatId: "-1001",
    messageThreadId: 77,
    messageId: 9001,
  };
  const store: ProviderReceiptStore = {
    async record() {},
    async get() { return locator; },
  };
  const resolver = new ReceiptEvidenceResolver(store);
  const evidence = await resolver.resolve(operation);
  assert.deepEqual(evidence, { status: "COMMITTED", locator });
});

test("missing receipt remains UNKNOWN and never proves non-delivery", async () => {
  const store: ProviderReceiptStore = {
    async record() {},
    async get() { return null; },
  };
  const resolver = new ReceiptEvidenceResolver(store);
  const evidence = await resolver.resolve(operation);
  assert.deepEqual(evidence, {
    status: "UNKNOWN",
    code: "DURABLE_PROVIDER_RECEIPT_NOT_FOUND",
  });
});
