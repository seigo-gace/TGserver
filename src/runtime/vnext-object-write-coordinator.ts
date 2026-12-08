import { createHash } from "crypto";
import {
  hashOperationRequest,
  OperationLedger,
  OperationRecord,
  TelegramLocator,
} from "../control/operation-ledger";
import { VNextRouteResolver } from "../ingest/vnext-pipeline";
import { ProviderDeliveryError } from "../providers/provider-errors";
import {
  TelegramBotApiHttpError,
  TelegramBotApiTransportError,
} from "../providers/telegram/hosted-bot-api-sender-factory";
import { ProviderPoolObjectUploadDispatcher } from "../providers/telegram/provider-pool-object-dispatcher";
import { PostgresObjectRouteBindingStore } from "../storage/postgres-object-route-binding-store";
import {
  ObjectChunkAttempt,
  PostgresObjectChunkJournal,
} from "../storage/postgres-object-chunk-journal";
import { PostgresObjectOperationIntentStore } from "../storage/postgres-object-operation-intent-store";
import { PostgresVNextObjectStore } from "../storage/postgres-object-store";
import {
  VNextManifestEncryption,
  VNextManifestLocator,
  VNextObjectManifest,
  VNEXT_OBJECT_MANIFEST_SCHEMA,
} from "../storage/vnext-object-manifest";
import {
  planVNextObjectTransport,
  VNextObjectTransportPolicy,
} from "../storage/vnext-object-transport-plan";

export type VNextObjectWriteResult =
  | {
      status: "committed";
      objectId: string;
      version?: number;
      logicalBytes?: number;
      sha256?: string;
      duplicate: boolean;
    }
  | {
      status: "retryable_failure";
      objectId: string;
      code: string;
      retryAfterMs?: number;
    }
  | {
      status: "reconciliation_required";
      objectId: string;
      code: string;
    };

export type VNextObjectWritePolicy = {
  transport: VNextObjectTransportPolicy;
  encryption: VNextManifestEncryption;
};

export class VNextObjectWriteCoordinatorError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextObjectWriteCoordinatorError";
  }
}

type RouteBindings = Pick<PostgresObjectRouteBindingStore, "get">;
type ObjectStore = Pick<PostgresVNextObjectStore, "getCurrentManifest" | "stageVersion" | "commitVersion">;
type ObjectIntents = Pick<PostgresObjectOperationIntentStore, "reservePut" | "get">;
type UploadDispatcher = Pick<ProviderPoolObjectUploadDispatcher, "resolve">;
type ChunkJournal = Pick<
  PostgresObjectChunkJournal,
  "begin" | "retryNotCommitted" | "recordCommitted" | "recordNotCommitted" | "recordAmbiguous"
>;

type UploadFailure = {
  code: string;
  certainty: "NOT_COMMITTED" | "AMBIGUOUS";
  retryAfterMs?: number;
};

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new VNextObjectWriteCoordinatorError(code);
  return normalized;
}

function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function uploadFailure(error: unknown): UploadFailure {
  if (error instanceof ProviderDeliveryError) {
    return {
      code: error.code,
      certainty: error.certainty,
      ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
    };
  }
  if (error instanceof TelegramBotApiHttpError) {
    const status = error.response.statusCode;
    const retrySeconds = error.response.body.parameters?.retry_after;
    const retryAfterMs = retrySeconds === undefined ? undefined : retrySeconds * 1000;
    return {
      code: `TELEGRAM_HTTP_${status}`,
      certainty: status >= 500 ? "AMBIGUOUS" : "NOT_COMMITTED",
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    };
  }
  if (error instanceof TelegramBotApiTransportError) {
    return { code: error.code, certainty: "AMBIGUOUS" };
  }
  return { code: "OBJECT_UPLOAD_OUTCOME_UNKNOWN", certainty: "AMBIGUOUS" };
}

function locatorForManifest(locator: TelegramLocator): VNextManifestLocator {
  return {
    providerId: locator.providerId,
    botSlotId: locator.botSlotId,
    chatId: locator.chatId,
    ...(locator.messageThreadId === undefined ? {} : { messageThreadId: locator.messageThreadId }),
    messageId: locator.messageId,
    ...(locator.fileId === undefined ? {} : { fileId: locator.fileId }),
    ...(locator.fileUniqueId === undefined ? {} : { fileUniqueId: locator.fileUniqueId }),
  };
}

function committedAttempt(attempt: ObjectChunkAttempt): TelegramLocator | null {
  return attempt.state === "COMMITTED" && attempt.locator ? { ...attempt.locator } : null;
}

/**
 * Durable Native Object write coordinator.
 *
 * Correctness boundary:
 * - Object→Route is already bound durably before upload.
 * - one Operation Ledger record owns caller idempotency.
 * - immutable Object PUT intent is persisted before provider I/O.
 * - each physical chunk has its own crash-safe attempt journal.
 * - REQUESTED/AMBIGUOUS attempts are never blindly resent.
 * - object metadata becomes visible only after every Telegram chunk is proven committed.
 * - transport thresholds and encryption policy are injected; no production values are guessed here.
 */
export class VNextObjectWriteCoordinator {
  constructor(
    private readonly ledger: OperationLedger,
    private readonly routes: VNextRouteResolver,
    private readonly routeBindings: RouteBindings,
    private readonly objects: ObjectStore,
    private readonly intents: ObjectIntents,
    private readonly dispatcher: UploadDispatcher,
    private readonly chunks: ChunkJournal,
    private readonly policy: VNextObjectWritePolicy,
  ) {
    required(policy.encryption.profile, "OBJECT_ENCRYPTION_PROFILE_REQUIRED");
  }

  async write(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
    bytes: Buffer;
    contentType?: string;
    idempotencyKey: string;
    priority?: number;
  }): Promise<VNextObjectWriteResult> {
    const tenantId = required(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = required(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const objectId = required(input.objectId, "OBJECT_ID_REQUIRED");
    const idempotencyKey = required(input.idempotencyKey, "IDEMPOTENCY_KEY_REQUIRED");
    if (!Buffer.isBuffer(input.bytes)) throw new VNextObjectWriteCoordinatorError("OBJECT_BYTES_REQUIRED");

    const binding = await this.routeBindings.get({ objectId, tenantId, namespaceId });
    if (!binding) throw new VNextObjectWriteCoordinatorError("OBJECT_ROUTE_BINDING_REQUIRED");
    const sha256 = digest(input.bytes);
    const requestHash = hashOperationRequest({
      tenant_id: tenantId,
      namespace_id: namespaceId,
      object_id: objectId,
      route_key: binding.routeKey,
      logical_bytes: input.bytes.length,
      sha256,
      content_type: input.contentType?.trim() || null,
      priority: input.priority ?? null,
    });
    const begin = await this.ledger.begin({
      kind: "OBJECT_PUT",
      scope: { tenantId, namespaceId },
      idempotencyKey,
      requestHash,
    });

    const resumed = await this.resumeExisting(begin.record, objectId, !begin.created);
    if (resumed) return resumed;

    let destination;
    try {
      destination = await this.routes.resolve({ tenantId, namespaceId, routeKey: binding.routeKey });
    } catch {
      return this.failBeforeDelivery(begin.record, objectId, "ROUTE_RESOLUTION_FAILED");
    }

    const current = await this.objects.getCurrentManifest({ tenantId, namespaceId, objectId });
    const version = (current?.version ?? 0) + 1;
    if (!Number.isSafeInteger(version) || version <= 0) {
      throw new VNextObjectWriteCoordinatorError("OBJECT_VERSION_INVALID");
    }

    let dispatch: Awaited<ReturnType<UploadDispatcher["resolve"]>> | undefined;
    let plan;
    if (input.bytes.length === 0) {
      plan = { layout: "direct" as const, logicalBytes: 0, chunks: [] };
    } else {
      try {
        dispatch = await this.dispatcher.resolve(destination, { tenantId, priority: input.priority });
        plan = planVNextObjectTransport({
          logicalBytes: input.bytes.length,
          capabilities: dispatch.slot.capabilities,
          policy: this.policy.transport,
        });
      } catch (error) {
        const failure = uploadFailure(error);
        // Dispatcher/transport construction has not called Telegram yet. Even an
        // unexpected local failure is therefore proven NOT_COMMITTED.
        return this.failBeforeDelivery(begin.record, objectId, failure.code, failure.retryAfterMs);
      }
    }

    await this.intents.reservePut({
      operationId: begin.record.operationId,
      objectId,
      version,
      expectedChunks: plan.chunks.length,
      logicalBytes: input.bytes.length,
      sha256,
      encryption: this.policy.encryption,
      layout: plan.layout,
    });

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
      if (!latest) throw new VNextObjectWriteCoordinatorError("OBJECT_OPERATION_NOT_FOUND");
      const concurrent = await this.resumeExisting(latest, objectId, true);
      if (concurrent) return concurrent;
      throw new VNextObjectWriteCoordinatorError("OBJECT_OPERATION_STATE_CONFLICT");
    }

    const manifestChunks: VNextObjectManifest["chunks"] = [];
    if (dispatch) {
      for (const chunk of plan.chunks) {
        const payload = Buffer.from(input.bytes.subarray(chunk.start, chunk.endExclusive));
        const chunkSha = digest(payload);
        let started = await this.chunks.begin({
          operationId: delivering.operationId,
          objectId,
          version,
          chunkIndex: chunk.index,
          bytes: payload.length,
          sha256: chunkSha,
          providerId: dispatch.slot.providerId,
          botSlotId: dispatch.slot.botSlotId,
          chatId: destination.chatId,
          messageThreadId: destination.topicId,
        });

        if (!started.uploadAllowed) {
          const proven = committedAttempt(started.attempt);
          if (proven) {
            manifestChunks.push({ index: chunk.index, bytes: payload.length, sha256: chunkSha, locator: locatorForManifest(proven) });
            continue;
          }
          if (started.attempt.state === "NOT_COMMITTED") {
            started = await this.chunks.retryNotCommitted(started.attempt.attemptId);
          }
          if (!started.uploadAllowed) {
            if (started.attempt.state === "REQUESTED") {
              await this.chunks.recordAmbiguous(started.attempt.attemptId, "OBJECT_CHUNK_REQUEST_UNRESOLVED");
            }
            return this.markAmbiguous(delivering, objectId, "OBJECT_CHUNK_DELIVERY_UNRESOLVED");
          }
        }

        let locator: TelegramLocator;
        try {
          locator = await dispatch.transport.upload({
            chatId: destination.chatId,
            topicId: destination.topicId,
            bytes: payload,
            fileName: `tgs-${objectId}-v${version}-c${chunk.index}.bin`,
            contentType: input.contentType,
          });
        } catch (error) {
          const failure = uploadFailure(error);
          if (failure.certainty === "NOT_COMMITTED") {
            await this.chunks.recordNotCommitted(started.attempt.attemptId, failure.code);
            await this.ledger.transition({
              operationId: delivering.operationId,
              expected: "DELIVERING",
              to: "FAILED_RETRYABLE",
              errorCode: failure.code,
            });
            return {
              status: "retryable_failure",
              objectId,
              code: failure.code,
              ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
            };
          }
          await this.chunks.recordAmbiguous(started.attempt.attemptId, failure.code);
          return this.markAmbiguous(delivering, objectId, failure.code);
        }

        const committed = await this.chunks.recordCommitted(started.attempt.attemptId, locator);
        if (!committed.locator) throw new VNextObjectWriteCoordinatorError("OBJECT_CHUNK_COMMITTED_LOCATOR_MISSING");
        manifestChunks.push({
          index: chunk.index,
          bytes: payload.length,
          sha256: chunkSha,
          locator: locatorForManifest(committed.locator),
        });
      }
    }

    const manifest: VNextObjectManifest = {
      schema: VNEXT_OBJECT_MANIFEST_SCHEMA,
      objectId,
      version,
      logicalBytes: input.bytes.length,
      sha256,
      encryption: { ...this.policy.encryption },
      layout: plan.layout,
      chunks: manifestChunks,
    };

    try {
      await this.objects.stageVersion({ tenantId, namespaceId, manifest });
      await this.objects.commitVersion({ tenantId, namespaceId, objectId, version });
    } catch {
      return this.markAmbiguous(delivering, objectId, "OBJECT_METADATA_COMMIT_UNRESOLVED");
    }

    const first = manifestChunks[0]?.locator;
    const committedRecord = await this.ledger.transition({
      operationId: delivering.operationId,
      expected: "DELIVERING",
      to: "TELEGRAM_COMMITTED",
      ...(first
        ? {
            locator: {
              ...first,
              manifestVersion: version,
            },
          }
        : {}),
    });
    await this.ledger.transition({
      operationId: committedRecord.operationId,
      expected: "TELEGRAM_COMMITTED",
      to: "COMPLETED",
    });
    return {
      status: "committed",
      objectId,
      version,
      logicalBytes: input.bytes.length,
      sha256,
      duplicate: !begin.created,
    };
  }

  private async resumeExisting(
    record: OperationRecord,
    objectId: string,
    duplicate: boolean,
  ): Promise<VNextObjectWriteResult | null> {
    if (!duplicate) return null;
    if (record.state === "COMPLETED" || record.state === "TELEGRAM_COMMITTED" || record.state === "INDEX_PENDING") {
      const intent = await this.intents.get(record.operationId);
      if (!intent || intent.kind !== "OBJECT_PUT" || intent.objectId !== objectId) {
        return { status: "reconciliation_required", objectId, code: "OBJECT_COMMIT_EVIDENCE_MISSING" };
      }
      if (record.state !== "COMPLETED") {
        await this.ledger.transition({
          operationId: record.operationId,
          expected: record.state,
          to: "COMPLETED",
        });
      }
      return {
        status: "committed", objectId, duplicate: true,
        version: intent.version, logicalBytes: intent.logicalBytes, sha256: intent.sha256,
      };
    }
    if (record.state === "DELIVERING" || record.state === "AMBIGUOUS_PROVIDER_ACK") {
      return { status: "reconciliation_required", objectId, code: "OBJECT_DELIVERY_STATE_UNRESOLVED" };
    }
    return null;
  }

  private async failBeforeDelivery(
    record: OperationRecord,
    objectId: string,
    code: string,
    retryAfterMs?: number,
  ): Promise<VNextObjectWriteResult> {
    await this.ledger.transition({
      operationId: record.operationId,
      expected: ["PENDING", "FAILED_RETRYABLE"],
      to: "FAILED_RETRYABLE",
      errorCode: code,
    });
    return {
      status: "retryable_failure",
      objectId,
      code,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    };
  }

  private async markAmbiguous(
    record: OperationRecord,
    objectId: string,
    code: string,
  ): Promise<VNextObjectWriteResult> {
    const latest = await this.ledger.get(record.operationId);
    if (!latest) throw new VNextObjectWriteCoordinatorError("OBJECT_OPERATION_NOT_FOUND");
    if (latest.state === "DELIVERING") {
      await this.ledger.transition({
        operationId: latest.operationId,
        expected: "DELIVERING",
        to: "AMBIGUOUS_PROVIDER_ACK",
        errorCode: code,
      });
    } else if (latest.state !== "AMBIGUOUS_PROVIDER_ACK") {
      if (latest.state === "PENDING" || latest.state === "FAILED_RETRYABLE") {
        await this.ledger.transition({
          operationId: latest.operationId,
          expected: latest.state,
          to: "FAILED_RETRYABLE",
          errorCode: code,
        });
        return { status: "retryable_failure", objectId, code };
      }
    }
    return { status: "reconciliation_required", objectId, code };
  }
}
