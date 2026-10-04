export type ProviderFailureCertainty = "NOT_COMMITTED" | "AMBIGUOUS";

export class ProviderDeliveryError extends Error {
  constructor(
    public readonly code: string,
    public readonly certainty: ProviderFailureCertainty,
    message = code,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ProviderDeliveryError";
    if (
      retryAfterMs !== undefined
      && (!Number.isSafeInteger(retryAfterMs) || retryAfterMs <= 0)
    ) {
      throw new Error("PROVIDER_RETRY_AFTER_INVALID");
    }
  }
}
