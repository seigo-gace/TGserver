import { CredentialResolver } from "../credential-resolver";
import { EligibleBotSlot } from "../provider-registry";
import { HostedTelegramObjectTransport } from "./hosted-object-transport";

export type HostedObjectTransportFactory = (
  credential: string,
  slot: EligibleBotSlot,
) => HostedTelegramObjectTransport | Promise<HostedTelegramObjectTransport>;

export interface TelegramObjectTransportResolver {
  resolve(slot: EligibleBotSlot): Promise<HostedTelegramObjectTransport>;
}

/** Resolves opaque credential_ref only at the final provider transport boundary. */
export class HostedBotApiObjectTransportResolver implements TelegramObjectTransportResolver {
  constructor(
    private readonly credentials: CredentialResolver,
    private readonly createTransport: HostedObjectTransportFactory,
  ) {}

  async resolve(slot: EligibleBotSlot): Promise<HostedTelegramObjectTransport> {
    if (slot.providerMode !== "HOSTED_BOT_API") {
      throw new Error("HOSTED_OBJECT_PROVIDER_MODE_UNSUPPORTED");
    }
    const credentialRef = slot.credentialRef.trim();
    if (!credentialRef) throw new Error("BOT_CREDENTIAL_REF_REQUIRED");
    const credential = String(await this.credentials.resolve(credentialRef)).trim();
    if (!credential) throw new Error("BOT_CREDENTIAL_EMPTY");
    const transport = await this.createTransport(credential, slot);
    if (!transport || typeof transport.upload !== "function"
      || typeof transport.download !== "function" || typeof transport.delete !== "function") {
      throw new Error("HOSTED_OBJECT_TRANSPORT_INVALID");
    }
    return transport;
  }
}
