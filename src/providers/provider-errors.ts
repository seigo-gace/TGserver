export type ProviderFailureCertainty = "NOT_COMMITTED" | "AMBIGUOUS";

export class ProviderDeliveryError extends Error {
  constructor(
    public readonly code: string,
    public readonly certainty: ProviderFailureCertainty,
    message = code,
  ) {
    super(message);
    this.name = "ProviderDeliveryError";
  }
}
