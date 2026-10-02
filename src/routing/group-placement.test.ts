import test from "node:test";
import assert from "node:assert/strict";
import { ActiveGroup } from "../registry/postgres-routing-registry";
import {
  GroupPlacementError,
  GroupPressureSnapshot,
  MeasuredGroupPlacementStrategy,
} from "./group-placement";

const GROUPS: ActiveGroup[] = [
  {
    groupId: "g-b",
    poolId: "pool-1",
    shardKey: "shard-02",
    providerId: "hosted",
    botSlotId: "bot-a",
    chatId: "-1002",
  },
  {
    groupId: "g-a",
    poolId: "pool-1",
    shardKey: "shard-01",
    providerId: "hosted",
    botSlotId: "bot-b",
    chatId: "-1001",
  },
  {
    groupId: "g-c",
    poolId: "pool-1",
    shardKey: "shard-03",
    providerId: "hosted",
    botSlotId: "bot-c",
    chatId: "-1003",
  },
];

function pressure(groupId: string, overrides: Partial<GroupPressureSnapshot> = {}): GroupPressureSnapshot {
  return {
    groupId,
    measuredAtMs: 1_800_000_000_000,
    providerHealthy: true,
    botHealthy: true,
    writeAllowed: true,
    activeTopicCount: 2,
    recentWriteRate: 1,
    queueWaitP95Ms: 10,
    queueWaitP99Ms: 20,
    telegramLatencyP95Ms: 30,
    recoveryBacklog: 0,
    estimatedGrowthBytesPerMinute: 100,
    ...overrides,
  };
}

const NOW = 1_800_000_100_000;

test("selects the lowest caller-supplied measured pressure without built-in weights", () => {
  const strategy = new MeasuredGroupPlacementStrategy((snapshot) => snapshot.queueWaitP95Ms);
  const decision = strategy.select(
    GROUPS,
    [
      pressure("g-a", { queueWaitP95Ms: 40 }),
      pressure("g-b", { queueWaitP95Ms: 5 }),
      pressure("g-c", { queueWaitP95Ms: 20 }),
    ],
    NOW,
  );
  assert.equal(decision.selected.groupId, "g-b");
  assert.equal(decision.score, 5);
});

test("hard-excludes unhealthy, write-disabled and cooldown groups before scoring", () => {
  const scored: string[] = [];
  const strategy = new MeasuredGroupPlacementStrategy((snapshot) => {
    scored.push(snapshot.groupId);
    return snapshot.queueWaitP95Ms;
  });
  const decision = strategy.select(
    GROUPS,
    [
      pressure("g-a", { providerHealthy: false, queueWaitP95Ms: 0 }),
      pressure("g-b", { cooldownUntilMs: NOW + 10_000, queueWaitP95Ms: 0 }),
      pressure("g-c", { queueWaitP95Ms: 20 }),
    ],
    NOW,
  );
  assert.equal(decision.selected.groupId, "g-c");
  assert.deepEqual(scored, ["g-c"]);
  assert.equal(decision.evaluations.find((item) => item.groupId === "g-a")?.excludedBy, "PROVIDER_UNHEALTHY");
  assert.equal(decision.evaluations.find((item) => item.groupId === "g-b")?.excludedBy, "COOLDOWN_ACTIVE");
});

test("missing pressure measurement is fail-closed rather than treated as zero pressure", () => {
  const strategy = new MeasuredGroupPlacementStrategy((snapshot) => snapshot.queueWaitP95Ms);
  const decision = strategy.select(
    GROUPS,
    [pressure("g-b", { queueWaitP95Ms: 7 }), pressure("g-c", { queueWaitP95Ms: 9 })],
    NOW,
  );
  assert.equal(decision.selected.groupId, "g-b");
  assert.equal(decision.evaluations.find((item) => item.groupId === "g-a")?.excludedBy, "MEASUREMENT_MISSING");
});

test("equal pressure uses shard_key then group_id deterministic tie-break", () => {
  const strategy = new MeasuredGroupPlacementStrategy(() => 10);
  const decision = strategy.select(
    GROUPS,
    [pressure("g-a"), pressure("g-b"), pressure("g-c")],
    NOW,
  );
  assert.equal(decision.selected.groupId, "g-a");
});

test("all hard-excluded candidates fail with no eligible group", () => {
  const strategy = new MeasuredGroupPlacementStrategy(() => 0);
  assert.throws(
    () => strategy.select(
      GROUPS,
      [
        pressure("g-a", { providerHealthy: false }),
        pressure("g-b", { botHealthy: false }),
        pressure("g-c", { writeAllowed: false }),
      ],
      NOW,
    ),
    (error: unknown) => {
      assert.ok(error instanceof GroupPlacementError);
      assert.equal(error.code, "NO_ELIGIBLE_GROUP");
      return true;
    },
  );
});

test("invalid scorer output is rejected instead of silently normalizing guessed pressure", () => {
  const strategy = new MeasuredGroupPlacementStrategy(() => Number.NaN);
  assert.throws(
    () => strategy.select([GROUPS[0]], [pressure("g-b")], NOW),
    (error: unknown) => {
      assert.ok(error instanceof GroupPlacementError);
      assert.equal(error.code, "GROUP_PRESSURE_SCORE_INVALID");
      return true;
    },
  );
});
