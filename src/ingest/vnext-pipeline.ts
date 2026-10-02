import {
  hashOperationRequest,
  IdempotencyConflictError,
  OperationLedger,
  OperationRecord,
  OperationStateConflictError,
  TelegramLocator,
} from "../control/operation-ledger";
import { ProviderDeliveryError } from "../providers/provider-errors";
import type { SchedulerOperationClass } from "../scheduler/operation-class";
import { RoutingDestination } from "../types";
import { VNextEventDocument, VNextEventEntry } from "./vnext-event";

export type VNextRouteScope = {
  tenantId: string;
  namespaceId: string;
  routeKey: string;
};

export type VNextRoutingDestination = RoutingDestination & {
  routeId: string;
  groupId: string;
  generation: number;
};

export interface VNextRouteResolver {
  resolve(scope: VNextRouteScope): VNextRoutingDestination | Promise<VNextRoutingDestination>;
}

export type EventCommitReceipt = {
  locator: TelegramLocator;
};

export type EventCommitContext = {
  operationId: string;
  tenantId: string;
  namespaceId: string;
  routeKey: string;
  operationClass: SchedulerOperationClass;
  priority?: number;
};

export interface EventCommitter {
  commit(
    entry: VNextEventEntry,
    destination: VNextRoutingDestination,
    context: EventCommitContext,
  ): Promise<EventCommitReceipt>;
}

export interface EventIndexWriter {
  add(document: VNextEventDocument): Promise<void>;
}

export type VNextIngestInput = {
  tenantId: string;
  namespaceId: string;
  routeKey: string;
  operationClass: SchedulerOperationClass;
  priority?: number;
  idempotencyKey: string;
  entry: VNextEventEntry;
};

export type VNextIngestResult =
  | {
      status: "committed";
      operationId: string;
      hash: string;
      duplicate: boolean;
      locator: TelegramLocator;
    }
  | {
      status: "committed_index_pending";
      operationId: string;
      hash: string;
      duplicate: boolean;
      locator: TelegramLocator;
    }
  | {
      status: "retryable_failure";
      operationId: string;
      hash: string;
      code: string;
      retryAfterMs?: number;
    }
  | {
      status: "reconciliation_required";
      operationId: string;
      hash: string;
      code: "AMBIGUOUS_PROVIDER_ACK" | "DELIVERY_STATE_UNRESOLVED";
    };

function errorCode(error: unknown, fallback: string): string {
  if (error instanceof ProviderDeliveryError) return error.code;
  return fallback;
}

function requestHash(input: VNextIngestInput): string {
  return hashOperationRequest({
    tenant_id: input.tenantId,
    namespace_id: input.namespaceId,
    route_key: input.routeKey,
    operation_class: input.operationClass,
    priority: input.priority ?? null,
    entry: input.entry,
  });
}

function eventHash(input: VNextIngestInput): string {
  return hashOperationRequest({
    tenant_id: input.tenantId,
    namespace_id: input.namespaceId,
    route_key: input.routeKey,
    entry: input.entry,
  });
}

function requireLocator(record: OperationRecord): TelegramLocator | null {
  return record.locator ? { ...record.locator } : null;
}

/**
 * vNext correctness coordinator.
 *
 * Ordering contract:
 * 1) reserve idempotency/operation state;
 * 2) resolve the generic tenant/namespace/route binding;
 * 3) persist DELIVERING before provider I/O;
 * 4) await Telegram/provider acknowledgement;
 * 5) persist TELEGRAM_COMMITTED + exact locator;
 * 6) write derived index;
 * 7) persist COMPLETED.
 *
 * If a process dies while DELIVERING, a subsequent duplicate must not blindly
 * resend. It is surfaced as reconciliation_required until recovery proves the
 * provider outcome.
 */
export class VNextIngestCoordinator {
  constructor(
    private readonly ledger: OperationLedger,
    private readonly routes: VNextRouteResolver,
    private readonly committer: EventCommitter,
    private readonly indexer: EventIndexWriter,
  ) {}

  async ingest(input: VNextIngestInput): Promise<VNextIngestResult> {
    const hash = eventHash(input);
    const begin = await this.ledger.begin({
      kind: "EVENT_INGEST",
      scope: { tenantId: input.tenantId, namespaceId: input.namespaceId },
      idempotencyKey: input.idempotencyKey,
      requestHash: requestHash(input),
    });
    return this.resume(begin.record, input, hash, !begin.created);
  }

  private async resume(
    record: OperationRecord,
    input: VNextIngestInput,
    hash: string,
    duplicate: boolean,
  ): Promise<VNextIngestResult> {
    switch (record.state) {
      case "COMPLETED": {
        const locator = requireLocator(record);
        if (!locator) {
          return {
            status: "reconciliation_required",
            operationId: record.operationId,
            hash,
            code: "DELIVERY_STATE_UNRESOLVED",
          };
        }
        return {
          status: "committed",
          operationId: record.operationId,
          hash,
          duplicate: true,
          locator,
        };
      }
      case "TELEGRAM_COMMITTED":
      case "INDEX_PENDING":
        return this.finishIndex(record, input, hash, duplicate);
      case "DELIVERING":
        return {
          status: "reconciliation_required",
          operationId: record.operationId,
          hash,
          code: "DELIVERY_STATE_UNRESOLVED",
        };
      case "AMBIGUOUS_PROVIDER_ACK":
        return {
          status: "reconciliation_required",
          operationId: record.operationId,
          hash,
          code: "AMBIGUOUS_PROVIDER_ACK",
        };
      case "PENDING":
      case "FAILED_RETRYABLE":
        return this.deliver(record, input, hash, duplicate);
      default: {
        const exhaustive: never = record.state;
        throw new Error(`OPERATION_STATE_UNHANDLED:${exhaustive}`);
      }
    }
  }

  private async deliver(
    record: OperationRecord,
    input: VNextIngestInput,
    hash: string,
    duplicate: boolean,
  ): Promise<VNextIngestResult> {
    let destination: VNextRoutingDestination;
    try {
      destination = await this.routes.resolve({
        tenantId: input.tenantId,
        namespaceId: input.namespaceId,
        routeKey: input.routeKey,
      });
    } catch {
      const failed = await this.safeTransitionToRetryable(record, "ROUTE_RESOLUTION_FAILED");
      return {
        status: "retryable_failure",
        operationId: failed.operationId,
        hash,
        code: "ROUTE_RESOLUTION_FAILED",
      };
    }

    let delivering: OperationRecord;
    try {
      delivering = await this.ledger.transition({
        operationId: record.operationId,
        expected: ["PENDING", "FAILED_RETRYABLE"],
        to: "DELIVERING",
        incrementAttempt: true,
      });
    } catch (error) {
      if (error instanceof OperationStateConflictError) {
        const latest = await this.ledger.get(record.operationId);
        if (!latest) throw new Error("OPERATION_NOT_FOUND");
        return this.resume(latest, input, hash, true);
      }
      throw error;
    }

    let receipt: EventCommitReceipt;
    try {
      receipt = await this.committer.commit(input.entry, destination, {
        operationId: delivering.operationId,
        tenantId: input.tenantId,
        namespaceId: input.namespaceId,
        routeKey: input.routeKey,
        operationClass: input.operationClass,
        priority: input.priority,
      });
    } catch (error) {
      if (error instanceof ProviderDeliveryError && error.certainty === "NOT_COMMITTED") {
        const failed = await this.ledger.transition({
          operationId: delivering.operationId,
          expected: "DELIVERING",
          to: "FAILED_RETRYABLE",
          errorCode: error.code,
        });
        return {
          status: "retryable_failure",
          operationId: failed.operationId,
          hash,
          code: error.code,
          ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
        };
      }

      const ambiguous = await this.ledger.transition({
        operationId: delivering.operationId,
        expected: "DELIVERING",
        to: "AMBIGUOUS_PROVIDER_ACK",
        errorCode: errorCode(error, "PROVIDER_ACK_UNKNOWN"),
      });
      return {
        status: "reconciliation_required",
        operationId: ambiguous.operationId,
        hash,
        code: "AMBIGUOUS_PROVIDER_ACK",
      };
    }

    const committed = await this.ledger.transition({
      operationId: delivering.operationId,
      expected: "DELIVERING",
      to: "TELEGRAM_COMMITTED",
      locator: receipt.locator,
    });
    return this.finishIndex(committed, input, hash, duplicate);
  }

  private async safeTransitionToRetryable(
    record: OperationRecord,
    code: string,
  ): Promise<OperationRecord> {
    if (record.state === "FAILED_RETRYABLE") {
      return this.ledger.transition({
        operationId: record.operationId,
        expected: "FAILED_RETRYABLE",
        to: "FAILED_RETRYABLE",
        errorCode: code,
      });
    }
    return this.ledger.transition({
      operationId: record.operationId,
      expected: "PENDING",
      to: "FAILED_RETRYABLE",
      errorCode: code,
    });
  }

  private async finishIndex(
    record: OperationRecord,
    input: VNextIngestInput,
    hash: string,
    duplicate: boolean,
  ): Promise<VNextIngestResult> {
    const locator = requireLocator(record);
    if (!locator) {
      return {
        status: "reconciliation_required",
        operationId: record.operationId,
        hash,
        code: "DELIVERY_STATE_UNRESOLVED",
      };
    }

    const document: VNextEventDocument = {
      id: hash,
      tenant_id: input.tenantId,
      namespace_id: input.namespaceId,
      route_key: input.routeKey,
      severity: input.entry.severity,
      message: input.entry.message,
      timestamp: input.entry.timestamp,
      hash,
      telegram_message_id: locator.messageId,
    };

    try {
      await this.indexer.add(document);
      const completed = await this.ledger.transition({
        operationId: record.operationId,
        expected: ["TELEGRAM_COMMITTED", "INDEX_PENDING"],
        to: "COMPLETED",
      });
      return {
        status: "committed",
        operationId: completed.operationId,
        hash,
        duplicate,
        locator,
      };
    } catch {
      let pending = record;
      try {
        pending = await this.ledger.transition({
          operationId: record.operationId,
          expected: ["TELEGRAM_COMMITTED", "INDEX_PENDING"],
          to: "INDEX_PENDING",
          errorCode: "INDEX_WRITE_FAILED",
        });
      } catch (error) {
        if (!(error instanceof OperationStateConflictError)) throw error;
        const latest = await this.ledger.get(record.operationId);
        if (!latest) throw new Error("OPERATION_NOT_FOUND");
        if (latest.state === "COMPLETED" && latest.locator) {
          return {
            status: "committed",
            operationId: latest.operationId,
            hash,
            duplicate: true,
            locator: latest.locator,
          };
        }
        throw error;
      }
      return {
        status: "committed_index_pending",
        operationId: pending.operationId,
        hash,
        duplicate,
        locator,
      };
    }
  }
}

export { IdempotencyConflictError, ProviderDeliveryError };
