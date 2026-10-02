import test from "node:test";
import assert from "node:assert/strict";
import { EnvironmentCredentialResolver } from "../credential-resolver";
import { EligibleBotSlot } from "../provider-registry";
import { HostedBotApiTextSenderResolver } from "./hosted-bot-sender-resolver";

const hostedSlot: EligibleBotSlot = {
  botSlotId: "TGS-VN-BOT-A",
  providerId: "hosted-primary",
  providerMode: "HOSTED_BOT_API",
  credentialRef: "env:TGS_VNEXT_BOT_A_TOKEN",
  capabilities: { schemaVersion: 1 },
  capabilityRevision: 1,
};

test("hosted sender resolves opaque credential_ref and forwards only through injected transport", async () => {
  const seenCredentials: string[] = [];
  const sends: unknown[][] = [];
  const resolver = new HostedBotApiTextSenderResolver(
    new EnvironmentCredentialResolver({ TGS_VNEXT_BOT_A_TOKEN: "secret-a" }),
    async (credential, slot) => {
      seenCredentials.push(credential);
      assert.equal(slot.botSlotId, "TGS-VN-BOT-A");
      return async (chatId, topicId, text) => {
        sends.push([chatId, topicId, text]);
        return 9001;
      };
    },
  );

  const sender = await resolver.resolve(hostedSlot);
  assert.equal(await sender("-1001", 77, "hello"), 9001);
  assert.deepEqual(seenCredentials, ["secret-a"]);
  assert.deepEqual(sends, [["-1001", 77, "hello"]]);
});

test("non-hosted provider mode fails before credential resolution", async () => {
  let credentialReads = 0;
  const resolver = new HostedBotApiTextSenderResolver(
    {
      resolve() {
        credentialReads += 1;
        return "must-not-be-read";
      },
    },
    () => async () => 1,
  );

  await assert.rejects(
    () => resolver.resolve({ ...hostedSlot, providerMode: "LOCAL_BOT_API" }),
    /HOSTED_SENDER_PROVIDER_MODE_UNSUPPORTED/,
  );
  assert.equal(credentialReads, 0);
});

test("missing environment credential fails closed before transport creation", async () => {
  let factoryCalls = 0;
  const resolver = new HostedBotApiTextSenderResolver(
    new EnvironmentCredentialResolver({}),
    () => {
      factoryCalls += 1;
      return async () => 1;
    },
  );

  await assert.rejects(
    () => resolver.resolve(hostedSlot),
    /CREDENTIAL_NOT_CONFIGURED/,
  );
  assert.equal(factoryCalls, 0);
});
