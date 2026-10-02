import test from "node:test";
import assert from "node:assert/strict";
import {
  hashOperationRequest,
  IdempotencyConflictError,
  InMemoryOperationLedger,
  OperationStateConflictError,
} from "./operation-ledger";

test("hashOperationRequest is stable across object key order", () => {
  const left = hashOperationRequest({ b: 2, a: { y: true, x: "v" } });
  const right = hashOperationRequest({ a: { x: "v", y: true }, b: 2 });
  assert.equal(left, right);
  assert.match(left, /^[a-f0-9]{64}$/);
});

test("ledger reuses exact idempotency request and rejects key reuse with different payload", async () => {
  const ledger = new InMemoryOperationLedger();
  const common = {
    kind: "EVENT_INGEST" as const,
    scope: { tenantId: "tenant-a", namespaceId: "logs" },
    idempotencyKey: "req-001",
  };
  const requestHash = hashOperationRequest({ message: "same" });
  const first = await ledger.begin({ ...common, requestHash });
  const second = await ledger.begin({ ...common, requestHash });

  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.record.operationId, first.record.operationId);

  await assert.rejects(
    () => ledger.begin({
      ...common,
      requestHash: hashOperationRequest({ message: "different" }),
    }),
    IdempotencyConflictError,
  );
});

test("ledger enforces compare-and-set state transitions and exact Telegram locator", async () => {
  const ledger = new InMemoryOperationLedger();
  const begin = await ledger.begin({
    kind: "EVENT_INGEST",
    scope: { tenantId: "tenant-a", namespaceId: "logs" },
    idempotencyKey: "req-002",
    requestHash: hashOperationRequest({ message: "hello" }),
  });

  const delivering = await ledger.transition({
    operationId: begin.record.operationId,
    expected: "PENDING",
    to: "DELIVERING",
    incrementAttempt: true,
  });
  assert.equal(delivering.attemptCount, 1);

  const committed = await ledger.transition({
    operationId: begin.record.operationId,
    expected: "DELIVERING",
    to: "TELEGRAM_COMMITTED",
    locator: {
      providerId: "hosted",
      botSlotId: "bot-a",
      chatId: "-100123",
      messageThreadId: 77,
      messageId: 9001,
    },
  });
  assert.equal(committed.locator?.chatId, "-100123");
  assert.equal(committed.locator?.messageId, 9001);

  await assert.rejects(
    () => ledger.transition({
      operationId: begin.record.operationId,
      expected: "PENDING",
      to: "DELIVERING",
    }),
    OperationStateConflictError,
  );
});

test("ambiguous provider state cannot be completed without reconciliation evidence", async () => {
  const ledger = new InMemoryOperationLedger();
  const begin = await ledger.begin({
    kind: "EVENT_INGEST",
    scope: { tenantId: "tenant-a", namespaceId: "logs" },
    idempotencyKey: "req-003",
    requestHash: hashOperationRequest({ message: "hello" }),
  });
  await ledger.transition({
    operationId: begin.record.operationId,
    expected: "PENDING",
    to: "DELIVERING",
  });
  await ledger.transition({
    operationId: begin.record.operationId,
    expected: "DELIVERING",
    to: "AMBIGUOUS_PROVIDER_ACK",
    errorCode: "NETWORK_TIMEOUT",
  });

  await assert.rejects(
    () => ledger.transition({
      operationId: begin.record.operationId,
      expected: "AMBIGUOUS_PROVIDER_ACK",
      to: "COMPLETED",
    }),
    /OPERATION_TRANSITION_INVALID/,
  );
});
