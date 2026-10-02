import { ProviderReceiptStore } from "../providers/provider-receipt-store";
import {
  ProviderEvidence,
  ProviderEvidenceResolver,
} from "./operation-reconciler";
import { OperationRecord } from "../control/operation-ledger";

/**
 * Strong local evidence resolver for the crash window after provider success.
 * A persisted exact provider receipt proves COMMITTED. Absence does not prove
 * failure and therefore remains UNKNOWN.
 */
export class ReceiptEvidenceResolver implements ProviderEvidenceResolver {
  constructor(private readonly receipts: ProviderReceiptStore) {}

  async resolve(operation: OperationRecord): Promise<ProviderEvidence> {
    const locator = await this.receipts.get(operation.operationId);
    if (locator) return { status: "COMMITTED", locator };
    return {
      status: "UNKNOWN",
      code: "DURABLE_PROVIDER_RECEIPT_NOT_FOUND",
    };
  }
}
