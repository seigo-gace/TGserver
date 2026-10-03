import test from "node:test";
import assert from "node:assert/strict";
import { CompositeVNextRuntimeWorker } from "./vnext-background-workers";

test("composite runtime worker starts in order and stops in reverse order", () => {
  const calls: string[] = [];
  const worker = new CompositeVNextRuntimeWorker([
    { start() { calls.push("a.start"); }, stop() { calls.push("a.stop"); } },
    { start() { calls.push("b.start"); }, stop() { calls.push("b.stop"); } },
    { start() { calls.push("c.start"); }, stop() { calls.push("c.stop"); } },
  ]);
  worker.start();
  worker.start();
  worker.stop();
  worker.stop();
  assert.deepEqual(calls, ["a.start", "b.start", "c.start", "c.stop", "b.stop", "a.stop"]);
});

test("composite runtime worker rolls back already-started workers when a later start fails", () => {
  const calls: string[] = [];
  const worker = new CompositeVNextRuntimeWorker([
    { start() { calls.push("a.start"); }, stop() { calls.push("a.stop"); } },
    { start() { calls.push("b.start"); throw new Error("B_START_FAILED"); }, stop() { calls.push("b.stop"); } },
  ]);
  assert.throws(() => worker.start(), /B_START_FAILED/);
  assert.deepEqual(calls, ["a.start", "b.start", "a.stop"]);
  worker.stop();
  assert.deepEqual(calls, ["a.start", "b.start", "a.stop"]);
});
