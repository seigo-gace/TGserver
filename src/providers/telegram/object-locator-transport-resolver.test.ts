import test from "node:test";
import assert from "node:assert/strict";
import { TelegramLocator } from "../../control/operation-ledger";
import { ProviderDeliveryError } from "../provider-errors";
import { EligibleBotSlot } from "../provider-registry";
import { HostedTelegramObjectTransport } from "./hosted-object-transport";
import { ObjectLocatorTransportResolver } from "./object-locator-transport-resolver";

const locator: TelegramLocator = {
  providerId: "hosted",
  botSlotId: "bot-a",
  chatId: "-1001",
  messageThreadId: 77,
  messageId: 901,
  fileId: "file-a",
};

const slot: EligibleBotSlot = {
  botSlotId: "bot-a",
  providerId: "hosted",
  providerMode: "HOSTED_BOT_API",
  credentialRef: "tg-vnext-bot-a",
  capabilities: { schemaVersion: 1, maxUploadBytes: 100, maxDownloadBytes: 100 },
  capabilityRevision: 1,
};

const transport: HostedTelegramObjectTransport = {
  async upload() { throw new Error("NOT_USED"); },
  async download() { return Buffer.from("abc"); },
  async delete() {},
};

test("resolver keeps exact durable Provider/Bot identity and does not re-select", async () => {
  const lookups: unknown[] = [];
  const selected: EligibleBotSlot[] = [];
  const resolver = new ObjectLocatorTransportResolver(
    {
      async resolve(input) {
        lookups.push(input);
        return slot;
      },
    },
    {
      async resolve(input) {
        selected.push(input);
        return transport;
      },
    },
    () => 1000,
  );
  assert.equal(await resolver.resolve(locator), transport);
  assert.deepEqual(lookups, [{
    providerId: "hosted",
    botSlotId: "bot-a",
    now: new Date(1000).toISOString(),
  }]);
  assert.deepEqual(selected.map((item) => [item.providerId, item.botSlotId]), [["hosted", "bot-a"]]);
});

test("missing historical Bot fails before transport creation", async () => {
  let transportCalls = 0;
  const resolver = new ObjectLocatorTransportResolver(
    { async resolve() { return null; } },
    { async resolve() { transportCalls++; return transport; } },
    () => 1000,
  );
  await assert.rejects(
    resolver.resolve(locator),
    (error: unknown) => {
      assert.equal(error instanceof ProviderDeliveryError, true);
      assert.equal((error as ProviderDeliveryError).code, "OBJECT_LOCATOR_BOT_UNAVAILABLE");
      assert.equal((error as ProviderDeliveryError).certainty, "NOT_COMMITTED");
      return true;
    },
  );
  assert.equal(transportCalls, 0);
});

test("resolver rejects registry identity mismatch", async () => {
  const resolver = new ObjectLocatorTransportResolver(
    { async resolve() { return { ...slot, botSlotId: "other-bot" }; } },
    { async resolve() { return transport; } },
    () => 1000,
  );
  await assert.rejects(
    resolver.resolve(locator),
    (error: unknown) => error instanceof ProviderDeliveryError
      && error.code === "OBJECT_LOCATOR_BOT_IDENTITY_MISMATCH",
  );
});
