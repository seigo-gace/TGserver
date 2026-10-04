import test from "node:test";
import assert from "node:assert/strict";
import { EligibleBotSlot } from "../providers/provider-registry";
import {
  BotSelectionError,
  BotPressureSnapshot,
  MeasuredBotSelectionStrategy,
} from "./bot-selection";

function slot(botSlotId: string, providerId = "hosted"): EligibleBotSlot {
  return {
    botSlotId,
    providerId,
    providerMode: "HOSTED_BOT_API",
    credentialRef: `vault:${botSlotId}`,
    capabilities: { schemaVersion: 1, supportsTopicManagement: true },
    capabilityRevision: 1,
  };
}

function pressure(botSlotId: string, overrides: Partial<BotPressureSnapshot> = {}): BotPressureSnapshot {
  return {
    botSlotId,
    measuredAtMs: 1000,
    healthy: true,
    queueWaitP95Ms: 10,
    telegramLatencyP95Ms: 20,
    recent429Count: 0,
    inFlight: 1,
    ...overrides,
  };
}

test("selects the lowest measured pressure without fixed runtime weights", () => {
  const strategy = new MeasuredBotSelectionStrategy(
    (snapshot) => snapshot.queueWaitP95Ms + snapshot.telegramLatencyP95Ms,
  );
  const decision = strategy.select(
    [slot("bot-b"), slot("bot-a")],
    [
      pressure("bot-a", { queueWaitP95Ms: 5, telegramLatencyP95Ms: 5 }),
      pressure("bot-b", { queueWaitP95Ms: 50, telegramLatencyP95Ms: 50 }),
    ],
    1000,
  );
  assert.equal(decision.selected.botSlotId, "bot-a");
  assert.equal(decision.score, 10);
});

test("missing measurement fails closed instead of treating unknown pressure as zero", () => {
  const strategy = new MeasuredBotSelectionStrategy(() => 0);
  assert.throws(
    () => strategy.select([slot("bot-a")], [], 1000),
    (error: unknown) => error instanceof BotSelectionError
      && error.code === "NO_MEASURED_HEALTHY_BOT_SLOT",
  );
});

test("unhealthy measured bot is excluded", () => {
  const strategy = new MeasuredBotSelectionStrategy(() => 0);
  assert.throws(
    () => strategy.select([slot("bot-a")], [pressure("bot-a", { healthy: false })], 1000),
    (error: unknown) => error instanceof BotSelectionError
      && error.code === "NO_MEASURED_HEALTHY_BOT_SLOT",
  );
});

test("equal scores use deterministic bot slot then provider tie-break", () => {
  const strategy = new MeasuredBotSelectionStrategy(() => 1);
  const decision = strategy.select(
    [slot("bot-b"), slot("bot-a", "provider-z"), slot("bot-a", "provider-a")],
    [pressure("bot-a"), pressure("bot-b")],
    1000,
  );
  assert.equal(decision.selected.botSlotId, "bot-a");
  assert.equal(decision.selected.providerId, "provider-a");
});

test("invalid injected score fails closed", () => {
  const strategy = new MeasuredBotSelectionStrategy(() => Number.NaN);
  assert.throws(
    () => strategy.select([slot("bot-a")], [pressure("bot-a")], 1000),
    (error: unknown) => error instanceof BotSelectionError
      && error.code === "BOT_PRESSURE_SCORE_INVALID",
  );
});
