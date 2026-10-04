import { CredentialResolver } from "../credential-resolver";
import { EligibleBotSlot } from "../provider-registry";
import { TelegramTextSenderResolver } from "./provider-pool-event-committer";
import { TopicMessageSender } from "./hosted-event-committer";

export type HostedSenderFactory = (
  credential: string,
  slot: EligibleBotSlot,
) => TopicMessageSender | Promise<TopicMessageSender>;

/**
 * Resolves an eligible Hosted Bot slot through the opaque credential_ref and
 * delegates concrete transport creation to an injected factory. Secret values
 * never enter the durable Provider/Bot registry or locator evidence.
 */
export class HostedBotApiTextSenderResolver implements TelegramTextSenderResolver {
  constructor(
    private readonly credentials: CredentialResolver,
    private readonly createSender: HostedSenderFactory,
  ) {}

  async resolve(slot: EligibleBotSlot): Promise<TopicMessageSender> {
    if (slot.providerMode !== "HOSTED_BOT_API") {
      throw new Error("HOSTED_SENDER_PROVIDER_MODE_UNSUPPORTED");
    }
    const credentialRef = slot.credentialRef.trim();
    if (!credentialRef) throw new Error("BOT_CREDENTIAL_REF_REQUIRED");
    const credential = String(await this.credentials.resolve(credentialRef)).trim();
    if (!credential) throw new Error("BOT_CREDENTIAL_EMPTY");
    const sender = await this.createSender(credential, slot);
    if (typeof sender !== "function") throw new Error("HOSTED_SENDER_INVALID");
    return sender;
  }
}
