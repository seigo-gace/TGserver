import { TelegramLocator } from "../control/operation-ledger";

export interface ProviderReceiptStore {
  record(operationId: string, locator: TelegramLocator): Promise<void>;
  get(operationId: string): Promise<TelegramLocator | null>;
}

export class ProviderReceiptConflictError extends Error {
  constructor(public readonly operationId: string) {
    super("PROVIDER_RECEIPT_CONFLICT");
    this.name = "ProviderReceiptConflictError";
  }
}
