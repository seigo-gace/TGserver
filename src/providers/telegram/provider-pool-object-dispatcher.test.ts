import test from "node:test";
import assert from "node:assert/strict";
import { VNextRoutingDestination } from "../../ingest/vnext-pipeline";
import { HierarchicalAdmissionController } from "../../scheduler/hierarchical-admission";
import { MeasuredBotSelectionStrategy } from "../../scheduler/bot-selection";
import { EligibleBotSlot } from "../provider-registry";
import { ProviderDeliveryError } from "../provider-errors";
import { HostedTelegramObjectTransport } from "./hosted-object-transport";
import { ProviderPoolObjectUploadDispatcher } from "./provider-pool-object-dispatcher";

const slot: EligibleBotSlot = {
  botSlotId: "bot-a",
  providerId: "hosted",
  providerMode: "HOSTED_BOT_API",
  credentialRef: "tg-vnext-bot-a",
  capabilities: { schemaVersion: 1, maxUploadBytes: 100, maxDownloadBytes: 100 },
  capabilityRevision: 1,
};

const destination: VNextRoutingDestination = {
  routeId: "route-1",
  groupId: "group-1",
  generation: 1,
  chatId: "-1001",
  topicId: 77,
  topicName: "object-topic",
};

const transport: HostedTelegramObjectTransport = {
  upload: async () => ({ providerId: "hosted", botSlotId: "bot-a", chatId: "-1001", messageId: 1 }),
  download: async () => Buffer.from("x"),
  delete: async () => undefined,
};

function dispatcher(capacity = 10) {
  const seenGroups: string[] = [];
  const instance = new ProviderPoolObjectUploadDispatcher({
    providers: {
      async listEligibleBotSlotsForGroup(groupId) {
        seenGroups.push(groupId);
        return [slot];
      },
    },
    pressure: {
      async snapshots() {
        return [{
          botSlotId: "bot-a",
          measuredAtMs: 1000,
          healthy: true,
          queueWaitP95Ms: 1,
          telegramLatencyP95Ms: 2,
          recent429Count: 0,
          inFlight: 0,
        }];
      },
    },
    botSelection: new MeasuredBotSelectionStrategy((snapshot) => snapshot.inFlight),
    admission: new HierarchicalAdmissionController(() => ({
      capacity,
      refillTokensPerSecond: 0.001,
    })),
    transportResolver: { async resolve(selected) { assert.equal(selected.botSlotId, "bot-a"); return transport; } },
    now: () => 1000,
  });
  return { instance, seenGroups };
}

test("object upload dispatcher selects only from exact resolved group and admits OBJECT_WRITE", async () => {
  const { instance, seenGroups } = dispatcher();
  const result = await instance.resolve(destination, { tenantId: "tenant-a" });
  assert.equal(result.slot.botSlotId, "bot-a");
  assert.equal(result.transport, transport);
  assert.deepEqual(seenGroups, ["group-1"]);
});

test("object upload dispatcher preserves scheduler backpressure retry hint", async () => {
  const { instance } = dispatcher(1);
  await instance.resolve(destination, { tenantId: "tenant-a" });
  await assert.rejects(
    instance.resolve(destination, { tenantId: "tenant-a" }),
    (error: unknown) => {
      assert.equal(error instanceof ProviderDeliveryError, true);
      const delivery = error as ProviderDeliveryError;
      assert.equal(delivery.code, "SCHEDULER_BACKPRESSURE");
      assert.equal(delivery.certainty, "NOT_COMMITTED");
      assert.equal(typeof delivery.retryAfterMs, "number");
      return true;
    },
  );
});

test("object upload dispatcher fails closed when pressure evidence is missing", async () => {
  const instance = new ProviderPoolObjectUploadDispatcher({
    providers: { async listEligibleBotSlotsForGroup() { return [slot]; } },
    pressure: { async snapshots() { return []; } },
    botSelection: new MeasuredBotSelectionStrategy(() => 0),
    admission: new HierarchicalAdmissionController(() => ({ capacity: 1, refillTokensPerSecond: 1 })),
    transportResolver: { async resolve() { return transport; } },
    now: () => 1000,
  });
  await assert.rejects(
    instance.resolve(destination, { tenantId: "tenant-a" }),
    (error: unknown) => {
      assert.equal(error instanceof ProviderDeliveryError, true);
      assert.equal((error as ProviderDeliveryError).code, "NO_MEASURED_HEALTHY_BOT_SLOT");
      return true;
    },
  );
});
