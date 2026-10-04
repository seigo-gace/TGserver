import {
  hashOperationRequest,
  OperationLedger,
  OperationRecord,
  TelegramLocator,
} from "../control/operation-ledger";
import { ProviderDeliveryError } from "../providers/provider-errors";
import {
  TelegramBotApiHttpError,
  TelegramBotApiTransportError,
} from "../providers/telegram/hosted-bot-api-sender-factory";
import { HostedTelegramObjectTransport } from "../providers/telegram/hosted-object-transport";
import {
  ObjectDeleteAttempt,
  PostgresObjectDeleteJournal,
} from "../storage/postgres-object-delete-journal";
import {
  ObjectDeleteLifecycleConflictError,
  PostgresObjectDeleteLifecycle,
} from "../storage/postgres-object-delete-lifecycle";
import { PostgresObjectOperationIntentStore } from "../storage/postgres-object-operation-intent-store";

export type VNextObjectDeleteResult = {
  status: "deleted" | "accepted";
  objectId: string;
  duplicate: boolean;
  code?: string;
  retryAfterMs?: number;
};

export interface ObjectDeleteTransportResolver {
  resolve(locator: TelegramLocator): Promise<Pick<HostedTelegramObjectTransport, "delete">>;
}

export class VNextObjectDeleteCoordinatorError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextObjectDeleteCoordinatorError";
  }
}

type DeleteLifecycle = Pick<PostgresObjectDeleteLifecycle, "begin" | "finalize">;
type DeleteIntents = Pick<PostgresObjectOperationIntentStore, "reserveDelete">;
type DeleteJournal = Pick<
  PostgresObjectDeleteJournal,
  "begin" | "retryNotCommitted" | "recordDeleted" | "recordNotCommitted" | "recordAmbiguous"
>;

type DeleteFailure = {
  code: string;
  certainty: "NOT_COMMITTED" | "AMBIGUOUS";
  retryAfterMs?: number;
};

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new VNextObjectDeleteCoordinatorError(code);
  return normalized;
}

function deleteFailure(error: unknown): DeleteFailure {
  if (error instanceof ProviderDeliveryError) {
    return {
      code: error.code,
      certainty: error.certainty,
      ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
    };
  }
  if (error instanceof TelegramBotApiHttpError) {
    const retrySeconds = error.response.body.parameters?.retry_after;
    if (error.response.statusCode === 429 && retrySeconds !== undefined) {
      return {
        code: "TELEGRAM_HTTP_429",
        certainty: "NOT_COMMITTED",
        retryAfterMs: retrySeconds * 1000,
      };
    }
    return { code: `TELEGRAM_HTTP_${error.response.statusCode}`, certainty: "AMBIGUOUS" };
  }
  if (error instanceof TelegramBotApiTransportError) {
    return { code: error.code, certainty: "AMBIGUOUS" };
  }
  return { code: "OBJECT_DELETE_OUTCOME_UNKNOWN", certainty: "AMBIGUOUS" };
}

function alreadyDeleted(attempt: ObjectDeleteAttempt): boolean {
  return attempt.state === "DELETED" || attempt.state === "CLEANED";
}

/**
 * Crash-safe Native Object delete coordinator.
 *
 * Physical deletion uses a per-chunk durable journal. The immutable delete
 * intent is persisted before provider I/O so recovery retains Object/version
 * identity even for zero-chunk objects. Unknown outcomes never trigger a blind
 * repeat. Logical finalization is delegated to the delete lifecycle, which
 * refuses completion while a primary delete is unproven or a replica is still
 * non-RETIRED.
 */
export class VNextObjectDeleteCoordinator {
  constructor(
    private readonly ledger: OperationLedger,
    private readonly lifecycle: DeleteLifecycle,
    private readonly intents: DeleteIntents,
    private readonly journal: DeleteJournal,
    private readonly transports: ObjectDeleteTransportResolver,
  ) {}

  async remove(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
    idempotencyKey: string;
  }): Promise<VNextObjectDeleteResult> {
    const tenantId = required(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = required(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const objectId = required(input.objectId, "OBJECT_ID_REQUIRED");
    const idempotencyKey = required(input.idempotencyKey, "IDEMPOTENCY_KEY_REQUIRED");
    const begin = await this.ledger.begin({
      kind: "OBJECT_DELETE",
      scope: { tenantId, namespaceId },
      idempotencyKey,
      requestHash: hashOperationRequest({ tenant_id: tenantId, namespace_id: namespaceId, object_id: objectId }),
    });
    const duplicate = !begin.created;

    if (begin.record.state === "COMPLETED") {
      return { status: "deleted", objectId, duplicate: true };
    }
    if (begin.record.state === "DELIVERING" || begin.record.state === "AMBIGUOUS_PROVIDER_ACK") {
      return {
        status: "accepted",
        objectId,
        duplicate: true,
        code: "OBJECT_DELETE_STATE_UNRESOLVED",
      };
    }

    const target = await this.lifecycle.begin({ tenantId, namespaceId, objectId });
    await this.intents.reserveDelete({
      operationId: begin.record.operationId,
      objectId,
      version: target.version,
      expectedChunks: target.chunks.length,
    });

    if (begin.record.state === "TELEGRAM_COMMITTED" || begin.record.state === "INDEX_PENDING") {
      return this.finalize(begin.record, target.version, { tenantId, namespaceId, objectId, duplicate: true });
    }

    let delivering: OperationRecord;
    try {
      delivering = await this.ledger.transition({
        operationId: begin.record.operationId,
        expected: ["PENDING", "FAILED_RETRYABLE"],
        to: "DELIVERING",
        incrementAttempt: true,
      });
    } catch {
      const latest = await this.ledger.get(begin.record.operationId);
      if (!latest) throw new VNextObjectDeleteCoordinatorError("OBJECT_DELETE_OPERATION_NOT_FOUND");
      if (latest.state === "COMPLETED") return { status: "deleted", objectId, duplicate: true };
      return { status: "accepted", objectId, duplicate: true, code: "OBJECT_DELETE_STATE_UNRESOLVED" };
    }

    for (const chunk of target.chunks) {
      let started = await this.journal.begin({
        operationId: delivering.operationId,
        objectId,
        version: target.version,
        chunkIndex: chunk.chunkIndex,
        locator: chunk.locator,
      });
      if (!started.deleteAllowed) {
        if (alreadyDeleted(started.attempt)) continue;
        if (started.attempt.state === "NOT_COMMITTED") {
          started = await this.journal.retryNotCommitted(started.attempt.attemptId);
        }
        if (!started.deleteAllowed) {
          if (started.attempt.state === "REQUESTED") {
            await this.journal.recordAmbiguous(
              started.attempt.attemptId,
              "OBJECT_DELETE_REQUEST_UNRESOLVED",
            );
          }
          await this.markAmbiguous(delivering, "OBJECT_DELETE_STATE_UNRESOLVED");
          return {
            status: "accepted",
            objectId,
            duplicate,
            code: "OBJECT_DELETE_STATE_UNRESOLVED",
          };
        }
      }

      try {
        const transport = await this.transports.resolve(chunk.locator);
        await transport.delete(chunk.locator.chatId, chunk.locator.messageId);
        await this.journal.recordDeleted(started.attempt.attemptId);
      } catch (error) {
        const failure = deleteFailure(error);
        if (failure.certainty === "NOT_COMMITTED") {
          await this.journal.recordNotCommitted(started.attempt.attemptId, failure.code);
          await this.ledger.transition({
            operationId: delivering.operationId,
            expected: "DELIVERING",
            to: "FAILED_RETRYABLE",
            errorCode: failure.code,
          });
          return {
            status: "accepted",
            objectId,
            duplicate,
            code: failure.code,
            ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
          };
        }
        await this.journal.recordAmbiguous(started.attempt.attemptId, failure.code);
        await this.markAmbiguous(delivering, failure.code);
        return { status: "accepted", objectId, duplicate, code: failure.code };
      }
    }

    const first = target.chunks[0]?.locator;
    const physicallyDeleted = await this.ledger.transition({
      operationId: delivering.operationId,
      expected: "DELIVERING",
      to: "TELEGRAM_COMMITTED",
      ...(first ? { locator: first } : {}),
    });
    return this.finalize(physicallyDeleted, target.version, { tenantId, namespaceId, objectId, duplicate });
  }

  private async finalize(
    record: OperationRecord,
    version: number,
    input: {
      tenantId: string;
      namespaceId: string;
      objectId: string;
      duplicate: boolean;
    },
  ): Promise<VNextObjectDeleteResult> {
    try {
      await this.lifecycle.finalize({
        tenantId: input.tenantId,
        namespaceId: input.namespaceId,
        objectId: input.objectId,
        version,
      });
    } catch (error) {
      if (
        error instanceof ObjectDeleteLifecycleConflictError
        && error.code === "OBJECT_DELETE_FINALIZE_NOT_READY"
      ) {
        return {
          status: "accepted",
          objectId: input.objectId,
          duplicate: input.duplicate,
          code: "OBJECT_DELETE_FINALIZE_PENDING",
        };
      }
      throw error;
    }
    await this.ledger.transition({
      operationId: record.operationId,
      expected: ["TELEGRAM_COMMITTED", "INDEX_PENDING"],
      to: "COMPLETED",
    });
    return { status: "deleted", objectId: input.objectId, duplicate: input.duplicate };
  }

  private async markAmbiguous(record: OperationRecord, code: string): Promise<void> {
    const latest = await this.ledger.get(record.operationId);
    if (!latest) throw new VNextObjectDeleteCoordinatorError("OBJECT_DELETE_OPERATION_NOT_FOUND");
    if (latest.state === "DELIVERING") {
      await this.ledger.transition({
        operationId: latest.operationId,
        expected: "DELIVERING",
        to: "AMBIGUOUS_PROVIDER_ACK",
        errorCode: code,
      });
    }
  }
}
