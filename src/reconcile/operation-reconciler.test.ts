import test from "node:test";
import assert from "node:assert/strict";
import {
  hashOperationRequest,
  InMemoryOperationLedger,
  OperationRecord,
} from "../control/operation-ledger";
import {
  OperationReconciler,
  ProviderEvidence,
  ProviderEvidenceResolver,
} from "./operation-reconciler";

async function uncertainOperation(
  ledger: InMemoryOperationLedger,
  key: string,
  ambiguous = true,
): Promise<OperationRecord> {
  const begin = await ledger.begin({
    kind: "EVENT_INGEST",
    scope: { tenantId: "tenant-a", namespaceId: "logs" },
    idempotencyKey: key,
    requestHash: hashOperationRequest({ key }),
  });
  const delivering = await ledger.transition({
    operationId: begin.record.operationId,
    expected: "PENDING",
    to: "DELIVERING",
    incrementAttempt: true,
  });
  if (!ambiguous) return delivering;
  return ledger.transition({
    operationId: delivering.operationId,
    expected: "DELIVERING",
    to: "AMBIGUOUS_PROVIDER_ACK",
    errorCode: "NETWORK_TIMEOUT",
  });
}

test("reconciler commits only with explicit provider evidence", async () => {
  const ledger = new InMemoryOperationLedger();
  const operation = await uncertainOperation(ledger, "committed");
  const resolver: ProviderEvidenceResolver = {
    async resolve(): Promise<ProviderEvidence> {
      return {
        status: "COMMITTED",
        locator: {
          providerId: "hosted",
          botSlotId: "bot-a",
          chatId: "-1001",
          messageThreadId: 77,
          messageId: 9001,
        },
      };
    },
  };
  const reconciler = new OperationReconciler(ledger, resolver);

  const result = await reconciler.runOnce({
    updatedBefore: "2100-01-01T00:00:00.000Z",
  });

  assert.deepEqual(result, {
    scanned: 1,
    committed: 1,
    retryable: 0,
    unresolved: 0,
    raced: 0,
    resolverErrors: 0,
  });
  const stored = await ledger.get(operation.operationId);
  assert.equal(stored?.state, "TELEGRAM_COMMITTED");
  assert.equal(stored?.locator?.messageId, 9001);
});

test("reconciler moves explicit non-commit evidence to retryable", async () => {
  const ledger = new InMemoryOperationLedger();
  const operation = await uncertainOperation(ledger, "not-committed", false);
  const reconciler = new OperationReconciler(ledger, {
    async resolve() {
      return { status: "NOT_COMMITTED", code: "PROVIDER_CONFIRMED_MISSING" } as const;
    },
  });

  const result = await reconciler.runOnce({
    updatedBefore: "2100-01-01T00:00:00.000Z",
  });

  assert.equal(result.retryable, 1);
  const stored = await ledger.get(operation.operationId);
  assert.equal(stored?.state, "FAILED_RETRYABLE");
  assert.equal(stored?.lastErrorCode, "PROVIDER_CONFIRMED_MISSING");
});

test("UNKNOWN evidence keeps ambiguous state unchanged", async () => {
  const ledger = new InMemoryOperationLedger();
  const operation = await uncertainOperation(ledger, "unknown");
  const reconciler = new OperationReconciler(ledger, {
    async resolve() {
      return { status: "UNKNOWN", code: "EVIDENCE_INSUFFICIENT" } as const;
    },
  });

  const result = await reconciler.runOnce({
    updatedBefore: "2100-01-01T00:00:00.000Z",
  });

  assert.equal(result.unresolved, 1);
  const stored = await ledger.get(operation.operationId);
  assert.equal(stored?.state, "AMBIGUOUS_PROVIDER_ACK");
  assert.equal(stored?.lastErrorCode, "NETWORK_TIMEOUT");
});

test("resolver errors do not mutate uncertain operation", async () => {
  const ledger = new InMemoryOperationLedger();
  const operation = await uncertainOperation(ledger, "resolver-error");
  const reconciler = new OperationReconciler(ledger, {
    async resolve() {
      throw new Error("PROVIDER_UNAVAILABLE");
    },
  });

  const result = await reconciler.runOnce({
    updatedBefore: "2100-01-01T00:00:00.000Z",
  });

  assert.equal(result.resolverErrors, 1);
  const stored = await ledger.get(operation.operationId);
  assert.equal(stored?.state, "AMBIGUOUS_PROVIDER_ACK");
});

test("reconciler treats concurrent state change as a race, not a failure", async () => {
  const ledger = new InMemoryOperationLedger();
  const operation = await uncertainOperation(ledger, "race");
  const reconciler = new OperationReconciler(ledger, {
    async resolve(candidate) {
      await ledger.transition({
        operationId: candidate.operationId,
        expected: "AMBIGUOUS_PROVIDER_ACK",
        to: "FAILED_RETRYABLE",
        errorCode: "RESOLVED_BY_OTHER_WORKER",
      });
      return {
        status: "COMMITTED",
        locator: {
          providerId: "hosted",
          botSlotId: "bot-a",
          chatId: "-1001",
          messageId: 9002,
        },
      } as const;
    },
  });

  const result = await reconciler.runOnce({
    updatedBefore: "2100-01-01T00:00:00.000Z",
  });

  assert.equal(result.raced, 1);
  const stored = await ledger.get(operation.operationId);
  assert.equal(stored?.state, "FAILED_RETRYABLE");
});
