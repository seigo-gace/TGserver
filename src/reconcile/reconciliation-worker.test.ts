import test from "node:test";
import assert from "node:assert/strict";
import {
  hashOperationRequest,
  InMemoryOperationLedger,
} from "../control/operation-ledger";
import { OperationReconciler } from "./operation-reconciler";
import { ReconciliationWorker } from "./reconciliation-worker";

async function createAmbiguous(ledger: InMemoryOperationLedger, key: string) {
  const begin = await ledger.begin({
    kind: "EVENT_INGEST",
    scope: { tenantId: "tenant-a", namespaceId: "logs" },
    idempotencyKey: key,
    requestHash: hashOperationRequest({ key }),
  });
  await ledger.transition({
    operationId: begin.record.operationId,
    expected: "PENDING",
    to: "DELIVERING",
    incrementAttempt: true,
  });
  await ledger.transition({
    operationId: begin.record.operationId,
    expected: "DELIVERING",
    to: "AMBIGUOUS_PROVIDER_ACK",
    errorCode: "NETWORK_TIMEOUT",
  });
  return begin.record.operationId;
}

test("worker computes stale cutoff and runs bounded reconciliation", async () => {
  const ledger = new InMemoryOperationLedger();
  const operationId = await createAmbiguous(ledger, "worker-commit");
  const reconciler = new OperationReconciler(ledger, {
    async resolve() {
      return {
        status: "COMMITTED",
        locator: {
          providerId: "hosted",
          botSlotId: "bot-a",
          chatId: "-1001",
          messageId: 9001,
        },
      } as const;
    },
  });
  const now = Date.parse("2100-01-01T00:01:00.000Z");
  const worker = new ReconciliationWorker(reconciler, {
    intervalMs: 1000,
    minimumUncertainAgeMs: 60_000,
    batchLimit: 25,
    now: () => now,
  });

  const cycle = await worker.runCycle();
  assert.equal(cycle.status, "ran");
  if (cycle.status === "ran") {
    assert.equal(cycle.cutoff, "2100-01-01T00:00:00.000Z");
    assert.equal(cycle.result.committed, 1);
  }
  assert.equal((await ledger.get(operationId))?.state, "TELEGRAM_COMMITTED");
});

test("worker never overlaps reconciliation cycles", async () => {
  const ledger = new InMemoryOperationLedger();
  await createAmbiguous(ledger, "worker-busy");

  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const reconciler = new OperationReconciler(ledger, {
    async resolve() {
      await gate;
      return { status: "UNKNOWN", code: "WAIT" } as const;
    },
  });
  const worker = new ReconciliationWorker(reconciler, {
    intervalMs: 1000,
    minimumUncertainAgeMs: 0,
    batchLimit: 25,
    now: () => Date.parse("2100-01-01T00:00:00.000Z"),
  });

  const first = worker.runCycle();
  await Promise.resolve();
  const second = await worker.runCycle();
  assert.deepEqual(second, { status: "skipped_busy" });
  release();
  const completed = await first;
  assert.equal(completed.status, "ran");
});
