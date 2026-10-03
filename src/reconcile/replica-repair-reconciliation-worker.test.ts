import test from "node:test";
import assert from "node:assert/strict";
import { ReplicaRepairReconciliationWorker } from "./replica-repair-reconciliation-worker";

const result = { candidates: 1, recovered: 1, retryable: 0, quarantined: 0, unresolved: 0 };

test("Replica reconciliation worker uses bounded age cutoff and skips concurrent cycle", async () => {
  const calls: Array<{ updatedBefore: string; limit: number }> = [];
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let first = true;
  const worker = new ReplicaRepairReconciliationWorker(
    {
      async runOnce(input) {
        calls.push(input);
        if (first) {
          first = false;
          await pending;
        }
        return result;
      },
    },
    {
      intervalMs: 1000,
      minimumRepairingAgeMs: 5000,
      batchLimit: 7,
      now: () => Date.parse("2026-10-03T00:01:00.000Z"),
    },
  );
  const running = worker.runCycle();
  assert.deepEqual(await worker.runCycle(), { status: "skipped_busy" });
  release?.();
  assert.deepEqual(await running, {
    status: "ran",
    result,
    cutoff: "2026-10-03T00:00:55.000Z",
  });
  assert.deepEqual(calls, [{ updatedBefore: "2026-10-03T00:00:55.000Z", limit: 7 }]);
});

test("Replica reconciliation worker start and stop are idempotent", () => {
  const worker = new ReplicaRepairReconciliationWorker(
    { async runOnce() { return result; } },
    { intervalMs: 60_000, minimumRepairingAgeMs: 0, batchLimit: 1 },
  );
  worker.start();
  worker.start();
  worker.stop();
  worker.stop();
});
