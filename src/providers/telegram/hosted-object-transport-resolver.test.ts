import test from "node:test";
import assert from "node:assert/strict";
import { CredentialResolver } from "../credential-resolver";
import { EligibleBotSlot } from "../provider-registry";
import { HostedBotApiObjectTransportResolver } from "./hosted-object-transport-resolver";

const slot: EligibleBotSlot = {
  botSlotId: "bot-a",
  providerId: "hosted",
  providerMode: "HOSTED_BOT_API",
  credentialRef: "tg-vnext-bot-a",
  capabilities: { schemaVersion: 1, maxUploadBytes: 10, maxDownloadBytes: 10 },
  capabilityRevision: 1,
};

const transport = {
  upload: async () => ({
    providerId: "hosted",
    botSlotId: "bot-a",
    chatId: "-1001",
    messageId: 1,
  }),
  download: async () => Buffer.from("x"),
  delete: async () => undefined,
};

test("object transport resolver dereferences only opaque credential ref at final boundary", async () => {
  const seen: string[] = [];
  const credentials: CredentialResolver = {
    async resolve(ref: string) {
      seen.push(ref);
      return "secret-token";
    },
  };
  let factoryCredential = "";
  const resolver = new HostedBotApiObjectTransportResolver(credentials, async (credential, selected) => {
    factoryCredential = credential;
    assert.equal(selected.botSlotId, "bot-a");
    return transport;
  });
  assert.equal(await resolver.resolve(slot), transport);
  assert.deepEqual(seen, ["tg-vnext-bot-a"]);
  assert.equal(factoryCredential, "secret-token");
});

test("non-hosted slots are rejected before credential access", async () => {
  let resolved = false;
  const credentials: CredentialResolver = {
    async resolve() { resolved = true; return "secret"; },
  };
  const resolver = new HostedBotApiObjectTransportResolver(credentials, async () => transport);
  await assert.rejects(
    resolver.resolve({ ...slot, providerMode: "LOCAL_BOT_API" }),
    /HOSTED_OBJECT_PROVIDER_MODE_UNSUPPORTED/,
  );
  assert.equal(resolved, false);
});

test("invalid transport factory output is rejected", async () => {
  const credentials: CredentialResolver = { async resolve() { return "secret"; } };
  const resolver = new HostedBotApiObjectTransportResolver(
    credentials,
    async () => ({ upload: async () => ({}) } as never),
  );
  await assert.rejects(resolver.resolve(slot), /HOSTED_OBJECT_TRANSPORT_INVALID/);
});
