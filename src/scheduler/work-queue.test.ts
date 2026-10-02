import test from "node:test";
import assert from "node:assert/strict";
import { HierarchicalAdmissionController, SchedulerRequest } from "./hierarchical-admission";
import { HierarchicalWorkQueue } from "./work-queue";

function request(tenantId: string, priority = 0): SchedulerRequest {
  return {
    providerId: "hosted",
    botSlotId: "bot-a",
    groupId: "group-a",
    classKey: "EVENT_NORMAL",
    tenantId,
    priority,
  };
}

function unlimited() {
  return new HierarchicalAdmissionController(() => ({
    capacity: 100,
    refillTokensPerSecond: 100,
  }));
}

test("FIFO is deterministic for equal effective priority", () => {
  const queue = new HierarchicalWorkQueue(unlimited(), () => 0);
  queue.enqueue({ workId: "a", request: request("t1"), payload: "A", enqueuedAtMs: 1000 });
  queue.enqueue({ workId: "b", request: request("t2"), payload: "B", enqueuedAtMs: 1000 });
  const first = queue.dequeue(2000);
  const second = queue.dequeue(2000);
  assert.equal(first.status, "admitted");
  assert.equal(second.status, "admitted");
  if (first.status === "admitted") assert.equal(first.work.workId, "a");
  if (second.status === "admitted") assert.equal(second.work.workId, "b");
});

test("age boost can promote older low-priority work without hard-coded boost values", () => {
  const queue = new HierarchicalWorkQueue(unlimited(), ({ ageMs }) => ageMs / 1000);
  queue.enqueue({ workId: "old", request: request("t1", 0), payload: "old", enqueuedAtMs: 1000 });
  queue.enqueue({ workId: "new", request: request("t2", 5), payload: "new", enqueuedAtMs: 9000 });
  const result = queue.dequeue(10000);
  assert.equal(result.status, "admitted");
  if (result.status === "admitted") assert.equal(result.work.workId, "old");
});

test("blocked tenant does not head-of-line block unrelated tenant", () => {
  const admission = new HierarchicalAdmissionController((scope) => ({
    capacity: scope.level === "TENANT" ? 1 : 100,
    refillTokensPerSecond: 1,
  }));
  assert.equal(admission.tryAcquire(request("tenant-a"), 1000).admitted, true);

  const queue = new HierarchicalWorkQueue(admission, () => 0);
  queue.enqueue({
    workId: "blocked-high",
    request: request("tenant-a", 10),
    payload: "blocked",
    enqueuedAtMs: 1000,
  });
  queue.enqueue({
    workId: "ready-low",
    request: request("tenant-b", 1),
    payload: "ready",
    enqueuedAtMs: 1000,
  });

  const result = queue.dequeue(1000);
  assert.equal(result.status, "admitted");
  if (result.status === "admitted") assert.equal(result.work.workId, "ready-low");
  assert.equal(queue.size(), 1);
});

test("all blocked work returns earliest useful retry without removing queue items", () => {
  const admission = new HierarchicalAdmissionController(() => ({
    capacity: 1,
    refillTokensPerSecond: 2,
  }));
  assert.equal(admission.tryAcquire(request("seed"), 1000).admitted, true);
  const queue = new HierarchicalWorkQueue(admission, () => 0);
  queue.enqueue({ workId: "a", request: request("a"), payload: 1, enqueuedAtMs: 1000 });
  queue.enqueue({ workId: "b", request: request("b"), payload: 2, enqueuedAtMs: 1000 });
  const result = queue.dequeue(1000);
  assert.equal(result.status, "blocked");
  if (result.status === "blocked") assert.equal(result.retryAfterMs, 500);
  assert.equal(queue.size(), 2);
});

test("duplicate work id and invalid age boost fail closed", () => {
  const queue = new HierarchicalWorkQueue(unlimited(), () => Number.NaN);
  queue.enqueue({ workId: "a", request: request("t1"), payload: 1, enqueuedAtMs: 1000 });
  assert.throws(() => queue.enqueue({
    workId: "a",
    request: request("t2"),
    payload: 2,
    enqueuedAtMs: 1000,
  }));
  assert.throws(() => queue.dequeue(2000));
});
