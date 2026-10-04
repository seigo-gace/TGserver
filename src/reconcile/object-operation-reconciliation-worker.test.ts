import test from "node:test";
import assert from "node:assert/strict";
import { ObjectOperationReconciliationWorker } from "./object-operation-reconciliation-worker";

const emptyResult = {
  candidates: 0,
  completed: 0,
  retryable: 0,
  unresolved: 0,
  raced: 0,
};

test("object reconciliation worker derives cutoff and forwards bounded batch", async () => {
  const calls: Array<{ updatedBefore: string; limit: number }> = [];
  const worker = new ObjectOperationReconciliationWorker(
    {
      async runOnce(input) {
        calls.push(input);
        return emptyResult;
      },
    },
    {
      intervalMs: 1000,
      minimumUncertainAgeMs: 5000,
      batchLimit: 25,
      now: () => Date.parse("2026-10-03T12:00:10.000Z"),
    },
  );
  const result = await worker.runCycle();
  assert.equal(result.status, "ran");
  assert.deepEqual(calls, [{
    updatedBefore: "2026-10-03T12:00:05.000Z",
    limit: 25,
  }]);
});

test("object reconciliation worker skips overlapping cycle", async () => {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const worker = new ObjectOperationReconciliationWorker(
    {
      async runOnce() {
        await blocked;
        return emptyResult;
      },
    },
    { intervalMs: 1000, minimumUncertainAgeMs: 0, batchLimit: 1, now: () => 1 },
  );
  const first = worker.runCycle();
  const second = await worker.runCycle();
  assert.deepEqual(second, { status: "skipped_busy" });
  release();
  assert.equal((await first).status, "ran");
});
