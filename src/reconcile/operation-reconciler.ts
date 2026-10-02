import {
  OperationLedger,
  OperationRecord,
  OperationStateConflictError,
  TelegramLocator,
} from "../control/operation-ledger";

export type ProviderEvidence =
  | {
      status: "COMMITTED";
      locator: TelegramLocator;
    }
  | {
      status: "NOT_COMMITTED";
      code: string;
    }
  | {
      status: "UNKNOWN";
      code: string;
    };

export interface ProviderEvidenceResolver {
  resolve(operation: OperationRecord): Promise<ProviderEvidence>;
}

export type ReconcileRunInput = {
  updatedBefore: string;
  limit?: number;
};

export type ReconcileRunResult = {
  scanned: number;
  committed: number;
  retryable: number;
  unresolved: number;
  raced: number;
  resolverErrors: number;
};

function requiredCode(value: string, fallback: string): string {
  return value.trim() || fallback;
}

/**
 * Deterministic reconciliation core.
 *
 * It never guesses provider outcome. Only explicit provider evidence may move an
 * uncertain operation to TELEGRAM_COMMITTED or FAILED_RETRYABLE. UNKNOWN leaves
 * the durable state untouched for a later pass.
 */
export class OperationReconciler {
  constructor(
    private readonly ledger: OperationLedger,
    private readonly evidence: ProviderEvidenceResolver,
  ) {}

  async runOnce(input: ReconcileRunInput): Promise<ReconcileRunResult> {
    const candidates = await this.ledger.list({
      states: ["DELIVERING", "AMBIGUOUS_PROVIDER_ACK"],
      updatedBefore: input.updatedBefore,
      limit: input.limit ?? 100,
    });

    const result: ReconcileRunResult = {
      scanned: candidates.length,
      committed: 0,
      retryable: 0,
      unresolved: 0,
      raced: 0,
      resolverErrors: 0,
    };

    for (const operation of candidates) {
      let evidence: ProviderEvidence;
      try {
        evidence = await this.evidence.resolve(operation);
      } catch {
        result.resolverErrors += 1;
        continue;
      }

      try {
        if (evidence.status === "COMMITTED") {
          await this.ledger.transition({
            operationId: operation.operationId,
            expected: operation.state,
            to: "TELEGRAM_COMMITTED",
            locator: evidence.locator,
          });
          result.committed += 1;
          continue;
        }

        if (evidence.status === "NOT_COMMITTED") {
          await this.ledger.transition({
            operationId: operation.operationId,
            expected: operation.state,
            to: "FAILED_RETRYABLE",
            errorCode: requiredCode(evidence.code, "PROVIDER_NOT_COMMITTED"),
          });
          result.retryable += 1;
          continue;
        }

        result.unresolved += 1;
      } catch (error) {
        if (error instanceof OperationStateConflictError) {
          result.raced += 1;
          continue;
        }
        throw error;
      }
    }

    return result;
  }
}
