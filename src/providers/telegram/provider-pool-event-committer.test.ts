import test from "node:test";
import assert from "node:assert/strict";
import { TelegramLocator } from "../../control/operation-ledger";
import { LogEntry } from "../../types";
import { ProviderReceiptStore } from "../provider-receipt-store";
import { ProviderDeliveryError } from "../provider-errors";
import { EligibleBotSlot } from "../provider-registry";
import { MeasuredBotSelectionStrategy } from "../../scheduler/bot-selection";
import { HierarchicalAdmissionController } from "../../scheduler/hierarchical-admission";
import {
  EventCommitContext,
  VNextRoutingDestination,
} from "../../ingest/vnext-pipeline";
import { ProviderPoolTelegramEventCommitter } from "./provider-pool-event-committer";

const entry: LogEntry = {
  project_id: "legacy-index-field",
  severity: "info",
  message: "provider pool event",
  timestamp: "2026-10-02T12:00:00.000Z",
};

const destination: VNextRoutingDestination = {
  routeId: "route-1",
  groupId: "group-1",
  generation: 2,
  chatId: "-1001",
  topicId: 77,
  topicName: "route-x#g2",
};

const context: EventCommitContext = {
  operationId: "op-1",
  tenantId: "tenant-a",
  namespaceId: "events",
  routeKey: "route-x",
  operationClass: "EVENT_NORMAL",
};

const slots: EligibleBotSlot[] = [
  {
    botSlotId: "bot-a",
    providerId: "hosted",
    providerMode: "HOSTED_BOT_API",
    credentialRef: "cred-a",
    capabilities: { schemaVersion: 1 },
    capabilityRevision: 1,
  },
  {
    botSlotId: "bot-b",
    providerId: "local",
    providerMode: "LOCAL_BOT_API",
    credentialRef: "cred-b",
    capabilities: { schemaVersion: 1, supportsLocalPathUpload: true },
    capabilityRevision: 2,
  },
];

function receiptStore(records: Array<{ operationId: string; locator: TelegramLocator }>): ProviderReceiptStore {
  const byOperation = new Map<string, TelegramLocator>();
  return {
    async record(operationId, locator) {
      records.push({ operationId, locator });
      byOperation.set(operationId, locator);
    },
    async get(operationId) {
      return byOperation.get(operationId) ?? null;
    },
  };
}

function healthyPressure() {
  return {
    async snapshots() {
      return [
        {
          botSlotId: "bot-a",
          measuredAtMs: 1000,
          healthy: true,
          queueWaitP95Ms: 10,
          telegramLatencyP95Ms: 10,
          recent429Count: 0,
          inFlight: 2,
        },
        {
          botSlotId: "bot-b",
          measuredAtMs: 1000,
          healthy: true,
          queueWaitP95Ms: 1,
          telegramLatencyP95Ms: 1,
          recent429Count: 0,
          inFlight: 0,
        },
      ];
    },
  };
}

function unlimitedAdmission() {
  return new HierarchicalAdmissionController(() => ({
    capacity: 100,
    refillTokensPerSecond: 100,
  }));
}

test("provider pool selects measured bot, admits hierarchy and journals exact selected locator", async () => {
  const records: Array<{ operationId: string; locator: TelegramLocator }> = [];
  const sends: Array<{ botSlotId: string; chatId: string; topicId: number; text: string }> = [];
  const committer = new ProviderPoolTelegramEventCommitter({
    providers: { async listEligibleBotSlotsForGroup(groupId) {
      assert.equal(groupId, "group-1");
      return slots;
    } },
    botSelection: new MeasuredBotSelectionStrategy((snapshot) => (
      snapshot.queueWaitP95Ms + snapshot.telegramLatencyP95Ms + snapshot.inFlight
    )),
    pressure: healthyPressure(),
    admission: unlimitedAdmission(),
    senderResolver: {
      resolve(slot) {
        return async (chatId, topicId, text) => {
          sends.push({ botSlotId: slot.botSlotId, chatId, topicId, text });
          return 901;
        };
      },
    },
    receipts: receiptStore(records),
    maxTextLength: 4096,
    now: () => 1000,
  });

  const result = await committer.commit(entry, destination, context);
  assert.equal(result.locator.providerId, "local");
  assert.equal(result.locator.botSlotId, "bot-b");
  assert.equal(result.locator.chatId, "-1001");
  assert.equal(result.locator.messageThreadId, 77);
  assert.equal(result.locator.messageId, 901);
  assert.deepEqual(sends, [{
    botSlotId: "bot-b",
    chatId: "-1001",
    topicId: 77,
    text: "provider pool event",
  }]);
  assert.equal(records.length, 1);
  assert.equal(records[0].operationId, "op-1");
  assert.equal(records[0].locator.botSlotId, "bot-b");
});

test("hierarchical backpressure fails before Telegram send and preserves retry delay", async () => {
  const admission = new HierarchicalAdmissionController(() => ({
    capacity: 1,
    refillTokensPerSecond: 1,
  }));
  assert.equal(admission.tryAcquire({
    providerId: "local",
    botSlotId: "bot-b",
    groupId: "group-1",
    classKey: "EVENT_NORMAL",
    tenantId: "tenant-a",
  }, 1000).admitted, true);
  let sendCalls = 0;
  const committer = new ProviderPoolTelegramEventCommitter({
    providers: { async listEligibleBotSlotsForGroup() { return slots; } },
    botSelection: new MeasuredBotSelectionStrategy((snapshot) => (
      snapshot.botSlotId === "bot-b" ? 0 : 10
    )),
    pressure: healthyPressure(),
    admission,
    senderResolver: {
      resolve() {
        return async () => { sendCalls += 1; return 1; };
      },
    },
    receipts: receiptStore([]),
    maxTextLength: 4096,
    now: () => 1000,
  });

  await assert.rejects(
    () => committer.commit(entry, destination, context),
    (error: unknown) => error instanceof ProviderDeliveryError
      && error.code === "SCHEDULER_BACKPRESSURE"
      && error.certainty === "NOT_COMMITTED"
      && error.retryAfterMs === 1000,
  );
  assert.equal(sendCalls, 0);
});

test("sender resolution failure is classified definitely before provider I/O", async () => {
  const committer = new ProviderPoolTelegramEventCommitter({
    providers: { async listEligibleBotSlotsForGroup() { return [slots[0]]; } },
    botSelection: new MeasuredBotSelectionStrategy(() => 0),
    pressure: {
      async snapshots() {
        return [{
          botSlotId: "bot-a",
          measuredAtMs: 1000,
          healthy: true,
          queueWaitP95Ms: 0,
          telegramLatencyP95Ms: 0,
          recent429Count: 0,
          inFlight: 0,
        }];
      },
    },
    admission: unlimitedAdmission(),
    senderResolver: { async resolve() { throw new Error("secret unavailable"); } },
    receipts: receiptStore([]),
    maxTextLength: 4096,
    now: () => 1000,
  });

  await assert.rejects(
    () => committer.commit(entry, destination, context),
    (error: unknown) => error instanceof ProviderDeliveryError
      && error.code === "PROVIDER_SENDER_RESOLUTION_FAILED"
      && error.certainty === "NOT_COMMITTED",
  );
});

test("measurement/planning failure is retryable and never guessed as ambiguous delivery", async () => {
  const committer = new ProviderPoolTelegramEventCommitter({
    providers: { async listEligibleBotSlotsForGroup() { return slots; } },
    botSelection: new MeasuredBotSelectionStrategy(() => 0),
    pressure: { async snapshots() { throw new Error("metrics unavailable"); } },
    admission: unlimitedAdmission(),
    senderResolver: { resolve() { return async () => 1; } },
    receipts: receiptStore([]),
    maxTextLength: 4096,
    now: () => 1000,
  });

  await assert.rejects(
    () => committer.commit(entry, destination, context),
    (error: unknown) => error instanceof ProviderDeliveryError
      && error.code === "DISPATCH_PLANNING_FAILED"
      && error.certainty === "NOT_COMMITTED",
  );
});
