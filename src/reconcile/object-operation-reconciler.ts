import {
  OperationLedger,
  OperationState,
  OperationStateConflictError,
  TelegramLocator,
} from "../control/operation-ledger";
import { ObjectDeleteLifecycleConflictError, PostgresObjectDeleteLifecycle } from "../storage/postgres-object-delete-lifecycle";
import { PostgresVNextObjectStore } from "../storage/postgres-object-store";
import { VNextManifestEncryption, VNextManifestLayout, VNextObjectManifest } from "../storage/vnext-object-manifest";

export type ObjectRecoveryOperationState = Extract<
  OperationState,
  "DELIVERING" | "AMBIGUOUS_PROVIDER_ACK" | "TELEGRAM_COMMITTED" | "INDEX_PENDING"
>;

export type ObjectPutRecoveryIntent = {
  operationId: string;
  kind: "OBJECT_PUT";
  state: ObjectRecoveryOperationState;
  tenantId: string;
  namespaceId: string;
  objectId: string;
  version: number;
  expectedChunks: number;
  logicalBytes: number;
  sha256: string;
  encryption: VNextManifestEncryption;
  layout: VNextManifestLayout;
};

export type ObjectDeleteRecoveryIntent = {
  operationId: string;
  kind: "OBJECT_DELETE";
  state: ObjectRecoveryOperationState;
  tenantId: string;
  namespaceId: string;
  objectId: string;
  version: number;
  expectedChunks: number;
};

export type ObjectRecoveryIntent = ObjectPutRecoveryIntent | ObjectDeleteRecoveryIntent;

export type ObjectPutAttemptEvidence = {
  chunkIndex: number;
  state: "REQUESTED" | "NOT_COMMITTED" | "COMMITTED" | "AMBIGUOUS" | "CLEANED" | "QUARANTINED";
  bytes: number;
  sha256: string;
  locator?: TelegramLocator;
};

export type ObjectDeleteAttemptEvidence = {
  chunkIndex: number;
  state: "REQUESTED" | "NOT_COMMITTED" | "DELETED" | "AMBIGUOUS" | "CLEANED" | "QUARANTINED";
  locator: TelegramLocator;
};

export interface ObjectOperationRecoveryStore {
  listCandidates(input: { updatedBefore: string; limit: number }): Promise<ObjectRecoveryIntent[]>;
  listPutAttempts(operationId: string): Promise<ObjectPutAttemptEvidence[]>;
  listDeleteAttempts(operationId: string): Promise<ObjectDeleteAttemptEvidence[]>;
}

type ObjectMetadata = Pick<PostgresVNextObjectStore, "getCurrentManifest">;
type DeleteLifecycle = Pick<PostgresObjectDeleteLifecycle, "finalize">;

export type ObjectOperationReconcileResult = {
  candidates: number;
  completed: number;
  retryable: number;
  unresolved: number;
  raced: number;
};

function positiveInt(value: number, code: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(code);
  return value;
}

function iso(value: string, code: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new Error(code);
  return parsed.toISOString();
}

function manifestMatchesIntent(manifest: VNextObjectManifest | null, intent: ObjectPutRecoveryIntent): boolean {
  if (!manifest) return false;
  if (
    manifest.objectId !== intent.objectId
    || manifest.version !== intent.version
    || manifest.logicalBytes !== intent.logicalBytes
    || manifest.sha256 !== intent.sha256
    || manifest.layout !== intent.layout
    || manifest.encryption.profile !== intent.encryption.profile
    || manifest.encryption.keyId !== intent.encryption.keyId
    || manifest.chunks.length !== intent.expectedChunks
  ) return false;
  return true;
}

function prefixIndexes(attempts: readonly { chunkIndex: number }[], expected: number): boolean {
  if (attempts.length > expected) return false;
  return attempts.every((attempt, index) => attempt.chunkIndex === index + 1);
}

function manifestLocator(manifest: VNextObjectManifest): TelegramLocator | undefined {
  const first = manifest.chunks[0]?.locator;
  if (!first) return undefined;
  return {
    providerId: first.providerId,
    botSlotId: first.botSlotId,
    chatId: first.chatId,
    ...(first.messageThreadId === undefined ? {} : { messageThreadId: first.messageThreadId }),
    messageId: first.messageId,
    ...(first.fileId === undefined ? {} : { fileId: first.fileId }),
    ...(first.fileUniqueId === undefined ? {} : { fileUniqueId: first.fileUniqueId }),
    manifestVersion: manifest.version,
  };
}

/**
 * Evidence-only recovery for Native Object operations.
 *
 * OBJECT_PUT never reconstructs or invents user payload. If provider outcomes
 * are proven but logical metadata is still missing, the operation becomes
 * FAILED_RETRYABLE so a caller replay with the original bytes can finish using
 * already-COMMITTED chunk journal rows without re-uploading them.
 *
 * OBJECT_DELETE can retry safely when every started delete is either proven
 * DELETED/CLEANED or NOT_COMMITTED, because a missing journal row proves that
 * provider deletion for that chunk never started. REQUESTED/AMBIGUOUS evidence
 * always remains unresolved.
 */
export class ObjectOperationReconciler {
  constructor(
    private readonly ledger: OperationLedger,
    private readonly recovery: ObjectOperationRecoveryStore,
    private readonly objects: ObjectMetadata,
    private readonly deletes: DeleteLifecycle,
  ) {}

  async runOnce(input: { updatedBefore: string; limit: number }): Promise<ObjectOperationReconcileResult> {
    const updatedBefore = iso(input.updatedBefore, "OBJECT_RECONCILE_CUTOFF_INVALID");
    const limit = positiveInt(input.limit, "OBJECT_RECONCILE_LIMIT_INVALID");
    const candidates = await this.recovery.listCandidates({ updatedBefore, limit });
    const result: ObjectOperationReconcileResult = {
      candidates: candidates.length,
      completed: 0,
      retryable: 0,
      unresolved: 0,
      raced: 0,
    };

    for (const candidate of candidates) {
      try {
        const outcome = candidate.kind === "OBJECT_PUT"
          ? await this.reconcilePut(candidate)
          : await this.reconcileDelete(candidate);
        result[outcome] += 1;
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

  private async reconcilePut(
    intent: ObjectPutRecoveryIntent,
  ): Promise<"completed" | "retryable" | "unresolved"> {
    const manifest = await this.objects.getCurrentManifest({
      tenantId: intent.tenantId,
      namespaceId: intent.namespaceId,
      objectId: intent.objectId,
    });
    if (manifestMatchesIntent(manifest, intent)) {
      let state = intent.state;
      if (state === "DELIVERING" || state === "AMBIGUOUS_PROVIDER_ACK") {
        const committed = await this.ledger.transition({
          operationId: intent.operationId,
          expected: state,
          to: "TELEGRAM_COMMITTED",
          ...(manifest ? { locator: manifestLocator(manifest) } : {}),
        });
        state = committed.state as ObjectRecoveryOperationState;
      }
      if (state === "TELEGRAM_COMMITTED" || state === "INDEX_PENDING") {
        await this.ledger.transition({
          operationId: intent.operationId,
          expected: state,
          to: "COMPLETED",
        });
        return "completed";
      }
    } else if (manifest && manifest.version >= intent.version) {
      // A different current manifest means the intended logical commit cannot be
      // reconstructed from facts available here. Never rewrite or roll it back.
      return "unresolved";
    }

    if (intent.state === "TELEGRAM_COMMITTED" || intent.state === "INDEX_PENDING") {
      // These states assert that metadata was already committed by the write
      // coordinator. Missing/mismatched metadata contradicts that invariant.
      return "unresolved";
    }

    const attempts = await this.recovery.listPutAttempts(intent.operationId);
    if (!prefixIndexes(attempts, intent.expectedChunks)) return "unresolved";
    if (attempts.some((attempt) => attempt.state === "REQUESTED" || attempt.state === "AMBIGUOUS")) {
      return "unresolved";
    }
    if (attempts.some((attempt) => attempt.state === "CLEANED" || attempt.state === "QUARANTINED")) {
      return "unresolved";
    }
    for (const attempt of attempts) {
      if (attempt.state === "COMMITTED" && !attempt.locator) return "unresolved";
    }

    await this.ledger.transition({
      operationId: intent.operationId,
      expected: intent.state,
      to: "FAILED_RETRYABLE",
      errorCode: "OBJECT_PUT_RECOVERY_RETRY_SAFE",
    });
    return "retryable";
  }

  private async reconcileDelete(
    intent: ObjectDeleteRecoveryIntent,
  ): Promise<"completed" | "retryable" | "unresolved"> {
    if (intent.state === "TELEGRAM_COMMITTED" || intent.state === "INDEX_PENDING") {
      return this.finalizeDelete(intent, intent.state);
    }

    const attempts = await this.recovery.listDeleteAttempts(intent.operationId);
    if (!prefixIndexes(attempts, intent.expectedChunks)) return "unresolved";
    if (attempts.some((attempt) => attempt.state === "REQUESTED" || attempt.state === "AMBIGUOUS")) {
      return "unresolved";
    }
    if (attempts.some((attempt) => attempt.state === "QUARANTINED")) return "unresolved";

    const allDeleted = attempts.length === intent.expectedChunks
      && attempts.every((attempt) => attempt.state === "DELETED" || attempt.state === "CLEANED");
    if (!allDeleted) {
      await this.ledger.transition({
        operationId: intent.operationId,
        expected: intent.state,
        to: "FAILED_RETRYABLE",
        errorCode: "OBJECT_DELETE_RECOVERY_RETRY_SAFE",
      });
      return "retryable";
    }

    const first = attempts[0]?.locator;
    const committed = await this.ledger.transition({
      operationId: intent.operationId,
      expected: intent.state,
      to: "TELEGRAM_COMMITTED",
      ...(first ? { locator: first } : {}),
    });
    return this.finalizeDelete(intent, committed.state as "TELEGRAM_COMMITTED");
  }

  private async finalizeDelete(
    intent: ObjectDeleteRecoveryIntent,
    state: "TELEGRAM_COMMITTED" | "INDEX_PENDING",
  ): Promise<"completed" | "unresolved"> {
    try {
      await this.deletes.finalize({
        tenantId: intent.tenantId,
        namespaceId: intent.namespaceId,
        objectId: intent.objectId,
        version: intent.version,
      });
    } catch (error) {
      if (
        error instanceof ObjectDeleteLifecycleConflictError
        && error.code === "OBJECT_DELETE_FINALIZE_NOT_READY"
      ) return "unresolved";
      throw error;
    }
    await this.ledger.transition({
      operationId: intent.operationId,
      expected: state,
      to: "COMPLETED",
    });
    return "completed";
  }
}
