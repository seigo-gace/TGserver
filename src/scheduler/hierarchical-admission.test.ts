import test from "node:test";
import assert from "node:assert/strict";
import {
  HierarchicalAdmissionController,
  SchedulerRequest,
  SchedulerScope,
} from "./hierarchical-admission";

const request: SchedulerRequest = {
  providerId: "hosted",
  botSlotId: "bot-a",
  groupId: "group-a",
  classKey: "EVENT_NORMAL",
  tenantId: "tenant-a",
};

function fixedPolicies(capacity = 1, refillTokensPerSecond = 1) {
  return () => ({ capacity, refillTokensPerSecond });
}

test("admission consumes all hierarchy levels atomically", () => {
  const controller = new HierarchicalAdmissionController(fixedPolicies(1, 1));
  const first = controller.tryAcquire(request, 1000);
  assert.equal(first.admitted, true);
  if (first.admitted) {
    assert.deepEqual(first.scopes.map((scope) => scope.level), [
      "PROVIDER", "BOT", "GROUP", "CLASS", "TENANT",
    ]);
  }
  const second = controller.tryAcquire(request, 1000);
  assert.equal(second.admitted, false);
  if (!second.admitted) assert.equal(second.retryAfterMs, 1000);
});

test("one blocked scope does not partially consume other scopes", () => {
  const controller = new HierarchicalAdmissionController((scope) => ({
    capacity: scope.level === "TENANT" ? 1 : 2,
    refillTokensPerSecond: 1,
  }));
  assert.equal(controller.tryAcquire(request, 1000).admitted, true);
  const blocked = controller.tryAcquire(request, 1000);
  assert.equal(blocked.admitted, false);

  const otherTenant = { ...request, tenantId: "tenant-b" };
  const admitted = controller.tryAcquire(otherTenant, 1000);
  assert.equal(admitted.admitted, true);
});

test("tenant budgets isolate fairness without blocking another tenant key", () => {
  const controller = new HierarchicalAdmissionController((scope) => ({
    capacity: scope.level === "TENANT" ? 1 : 10,
    refillTokensPerSecond: 1,
  }));
  assert.equal(controller.tryAcquire(request, 1000).admitted, true);
  assert.equal(controller.tryAcquire(request, 1000).admitted, false);
  assert.equal(controller.tryAcquire({ ...request, tenantId: "tenant-b" }, 1000).admitted, true);
});

test("Telegram retry-after cooldown blocks the exact scope and preserves longest cooldown", () => {
  const controller = new HierarchicalAdmissionController(fixedPolicies(10, 10));
  const botScope: SchedulerScope = { level: "BOT", key: "bot-a" };
  controller.recordCooldown(botScope, 6000, 1000);
  controller.recordCooldown(botScope, 4000, 1000);
  const blocked = controller.tryAcquire(request, 2000);
  assert.equal(blocked.admitted, false);
  if (!blocked.admitted) {
    assert.equal(blocked.retryAfterMs, 4000);
    assert.equal(blocked.blocked.some((item) => item.reason === "COOLDOWN"), true);
  }
  assert.equal(controller.tryAcquire(request, 6000).admitted, true);
});

test("refill is derived from injected policy rather than fixed constants", () => {
  const controller = new HierarchicalAdmissionController(fixedPolicies(1, 2));
  assert.equal(controller.tryAcquire(request, 1000).admitted, true);
  const tooEarly = controller.tryAcquire(request, 1200);
  assert.equal(tooEarly.admitted, false);
  if (!tooEarly.admitted) assert.equal(tooEarly.retryAfterMs, 300);
  assert.equal(controller.tryAcquire(request, 1500).admitted, true);
});

test("priority is validated but weighting remains policy-owned", () => {
  const seen: Array<{ level: string; priority?: number }> = [];
  const controller = new HierarchicalAdmissionController((scope, input) => {
    seen.push({ level: scope.level, priority: input.priority });
    return { capacity: 2, refillTokensPerSecond: 1 };
  });
  assert.equal(controller.tryAcquire({ ...request, priority: 7 }, 1000).admitted, true);
  assert.equal(seen.every((item) => item.priority === 7), true);
  assert.throws(() => controller.tryAcquire({ ...request, priority: -1 }, 1000));
});
