import test from "node:test";
import assert from "node:assert/strict";
import { EligibleBotSlot } from "../providers/provider-registry";
import { ActiveGroup } from "../registry/postgres-routing-registry";
import { MeasuredGroupPlacementStrategy } from "../routing/group-placement";
import { MeasuredBotSelectionStrategy } from "./bot-selection";
import { VNextDispatchPlanner } from "./dispatch-planner";

const groups: ActiveGroup[] = [
  {
    groupId: "group-b",
    poolId: "pool-1",
    shardKey: "shard-02",
    providerId: "hosted",
    botSlotId: "legacy-b",
    chatId: "-1002",
  },
  {
    groupId: "group-a",
    poolId: "pool-1",
    shardKey: "shard-01",
    providerId: "hosted",
    botSlotId: "legacy-a",
    chatId: "-1001",
  },
];

const slots: EligibleBotSlot[] = [
  {
    botSlotId: "bot-b",
    providerId: "hosted",
    providerMode: "HOSTED_BOT_API",
    credentialRef: "vault:bot-b",
    capabilities: { schemaVersion: 1 },
    capabilityRevision: 2,
  },
  {
    botSlotId: "bot-a",
    providerId: "hosted",
    providerMode: "HOSTED_BOT_API",
    credentialRef: "vault:bot-a",
    capabilities: { schemaVersion: 1 },
    capabilityRevision: 3,
  },
];

test("planner selects measured group first, then only registry-eligible bot slots for that group", async () => {
  const calls: string[] = [];
  const planner = new VNextDispatchPlanner(
    {
      async listActiveGroups(poolId: string) {
        calls.push(`groups:${poolId}`);
        return groups;
      },
    },
    {
      async listEligibleBotSlotsForGroup(groupId: string, now: string) {
        calls.push(`bots:${groupId}:${now}`);
        assert.equal(groupId, "group-a");
        return slots;
      },
    },
    new MeasuredGroupPlacementStrategy((snapshot) => snapshot.queueWaitP95Ms),
    new MeasuredBotSelectionStrategy((snapshot) => snapshot.telegramLatencyP95Ms),
    {
      async groups(input) {
        calls.push(`group-pressure:${input.length}`);
        return [
          {
            groupId: "group-a",
            measuredAtMs: 1000,
            providerHealthy: true,
            botHealthy: true,
            writeAllowed: true,
            activeTopicCount: 1,
            recentWriteRate: 1,
            queueWaitP95Ms: 5,
            queueWaitP99Ms: 8,
            telegramLatencyP95Ms: 20,
            recoveryBacklog: 0,
            estimatedGrowthBytesPerMinute: 1,
          },
          {
            groupId: "group-b",
            measuredAtMs: 1000,
            providerHealthy: true,
            botHealthy: true,
            writeAllowed: true,
            activeTopicCount: 1,
            recentWriteRate: 1,
            queueWaitP95Ms: 50,
            queueWaitP99Ms: 80,
            telegramLatencyP95Ms: 20,
            recoveryBacklog: 0,
            estimatedGrowthBytesPerMinute: 1,
          },
        ];
      },
      async bots(input) {
        calls.push(`bot-pressure:${input.length}`);
        return [
          {
            botSlotId: "bot-a",
            measuredAtMs: 1000,
            healthy: true,
            queueWaitP95Ms: 1,
            telegramLatencyP95Ms: 10,
            recent429Count: 0,
            inFlight: 0,
          },
          {
            botSlotId: "bot-b",
            measuredAtMs: 1000,
            healthy: true,
            queueWaitP95Ms: 1,
            telegramLatencyP95Ms: 100,
            recent429Count: 0,
            inFlight: 0,
          },
        ];
      },
    },
  );

  const plan = await planner.plan({
    poolId: "pool-1",
    nowMs: 1000,
    nowIso: "2026-10-02T11:45:00.000Z",
  });
  assert.equal(plan.group.selected.groupId, "group-a");
  assert.equal(plan.bot.selected.botSlotId, "bot-a");
  assert.deepEqual(calls, [
    "groups:pool-1",
    "group-pressure:2",
    "bots:group-a:2026-10-02T11:45:00.000Z",
    "bot-pressure:2",
  ]);
});
