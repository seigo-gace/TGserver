import { SqlExecutor } from "../control/postgres-operation-ledger";
import { VNextManifestEncryption, VNextManifestLayout } from "./vnext-object-manifest";

export type ObjectOperationIntentKind = "OBJECT_PUT" | "OBJECT_DELETE";

export type ObjectPutOperationIntent = {
  operationId: string;
  kind: "OBJECT_PUT";
  objectId: string;
  version: number;
  expectedChunks: number;
  logicalBytes: number;
  sha256: string;
  encryption: VNextManifestEncryption;
  layout: VNextManifestLayout;
  createdAt: string;
};

export type ObjectDeleteOperationIntent = {
  operationId: string;
  kind: "OBJECT_DELETE";
  objectId: string;
  version: number;
  expectedChunks: number;
  createdAt: string;
};

export type ObjectOperationIntent = ObjectPutOperationIntent | ObjectDeleteOperationIntent;

export class ObjectOperationIntentConflictError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "ObjectOperationIntentConflictError";
  }
}

type Row = Record<string, unknown>;

const SELECT_COLUMNS = `
  operation_id, operation_kind, object_id, version, expected_chunks,
  logical_bytes, sha256, encryption_profile, encryption_key_id, layout, created_at
`;

function text(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ObjectOperationIntentConflictError(code);
  return value.trim();
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function uuid(value: unknown, code: string): string {
  const normalized = text(value, code).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    throw new ObjectOperationIntentConflictError(code);
  }
  return normalized;
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new ObjectOperationIntentConflictError(code);
  return parsed;
}

function nonNegativeInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new ObjectOperationIntentConflictError(code);
  return parsed;
}

function sha256(value: unknown): string {
  const normalized = text(value, "OBJECT_INTENT_SHA256_INVALID").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) {
    throw new ObjectOperationIntentConflictError("OBJECT_INTENT_SHA256_INVALID");
  }
  return normalized;
}

function iso(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  throw new ObjectOperationIntentConflictError("OBJECT_INTENT_CREATED_AT_INVALID");
}

function layout(value: unknown): VNextManifestLayout {
  const normalized = text(value, "OBJECT_INTENT_LAYOUT_INVALID");
  if (normalized !== "direct" && normalized !== "chunked") {
    throw new ObjectOperationIntentConflictError("OBJECT_INTENT_LAYOUT_INVALID");
  }
  return normalized;
}

function intentFromRow(row: Row): ObjectOperationIntent {
  const kind = text(row.operation_kind, "OBJECT_INTENT_KIND_INVALID");
  const common = {
    operationId: uuid(row.operation_id, "OPERATION_ID_INVALID"),
    objectId: uuid(row.object_id, "OBJECT_ID_INVALID"),
    version: positiveInt(row.version, "OBJECT_VERSION_INVALID"),
    expectedChunks: nonNegativeInt(row.expected_chunks, "OBJECT_INTENT_CHUNK_COUNT_INVALID"),
    createdAt: iso(row.created_at),
  };
  if (kind === "OBJECT_DELETE") return { ...common, kind };
  if (kind !== "OBJECT_PUT") throw new ObjectOperationIntentConflictError("OBJECT_INTENT_KIND_INVALID");
  const logicalBytes = nonNegativeInt(row.logical_bytes, "OBJECT_LOGICAL_BYTES_INVALID");
  const intentLayout = layout(row.layout);
  const expectedChunks = common.expectedChunks;
  if (
    (logicalBytes === 0 && (intentLayout !== "direct" || expectedChunks !== 0))
    || (logicalBytes > 0 && intentLayout === "direct" && expectedChunks !== 1)
    || (logicalBytes > 0 && intentLayout === "chunked" && expectedChunks <= 0)
  ) {
    throw new ObjectOperationIntentConflictError("OBJECT_INTENT_SHAPE_INVALID");
  }
  const keyId = optionalText(row.encryption_key_id);
  return {
    ...common,
    kind,
    logicalBytes,
    sha256: sha256(row.sha256),
    encryption: {
      profile: text(row.encryption_profile, "OBJECT_ENCRYPTION_PROFILE_REQUIRED"),
      ...(keyId ? { keyId } : {}),
    },
    layout: intentLayout,
  };
}

function putEqual(left: ObjectPutOperationIntent, right: Omit<ObjectPutOperationIntent, "createdAt">): boolean {
  return left.operationId === right.operationId
    && left.objectId === right.objectId
    && left.version === right.version
    && left.expectedChunks === right.expectedChunks
    && left.logicalBytes === right.logicalBytes
    && left.sha256 === right.sha256
    && left.encryption.profile === right.encryption.profile
    && left.encryption.keyId === right.encryption.keyId
    && left.layout === right.layout;
}

function deleteEqual(
  left: ObjectDeleteOperationIntent,
  right: Omit<ObjectDeleteOperationIntent, "createdAt">,
): boolean {
  return left.operationId === right.operationId
    && left.objectId === right.objectId
    && left.version === right.version
    && left.expectedChunks === right.expectedChunks;
}

/**
 * Immutable durable intent for Object provider operations.
 *
 * The intent is persisted before physical Telegram I/O. Recovery can therefore
 * distinguish a missing attempt (provider was never called) from an unresolved
 * REQUESTED/AMBIGUOUS attempt, and can recover the logical Object target even
 * for zero-byte Objects that have no physical chunk rows.
 */
export class PostgresObjectOperationIntentStore {
  constructor(private readonly sql: SqlExecutor) {}

  async get(operationIdInput: string): Promise<ObjectOperationIntent | null> {
    const operationId = uuid(operationIdInput, "OPERATION_ID_INVALID");
    const result = await this.sql.query<Row>(
      `SELECT ${SELECT_COLUMNS}
       FROM tgs_object_operation_intents
       WHERE operation_id = $1
       LIMIT 1`,
      [operationId],
    );
    return result.rows[0] ? intentFromRow(result.rows[0]) : null;
  }

  async reservePut(input: {
    operationId: string;
    objectId: string;
    version: number;
    expectedChunks: number;
    logicalBytes: number;
    sha256: string;
    encryption: VNextManifestEncryption;
    layout: VNextManifestLayout;
  }): Promise<ObjectPutOperationIntent> {
    const normalized: Omit<ObjectPutOperationIntent, "createdAt"> = {
      operationId: uuid(input.operationId, "OPERATION_ID_INVALID"),
      kind: "OBJECT_PUT",
      objectId: uuid(input.objectId, "OBJECT_ID_INVALID"),
      version: positiveInt(input.version, "OBJECT_VERSION_INVALID"),
      expectedChunks: nonNegativeInt(input.expectedChunks, "OBJECT_INTENT_CHUNK_COUNT_INVALID"),
      logicalBytes: nonNegativeInt(input.logicalBytes, "OBJECT_LOGICAL_BYTES_INVALID"),
      sha256: sha256(input.sha256),
      encryption: {
        profile: text(input.encryption.profile, "OBJECT_ENCRYPTION_PROFILE_REQUIRED"),
        ...(input.encryption.keyId?.trim() ? { keyId: input.encryption.keyId.trim() } : {}),
      },
      layout: input.layout,
    };
    if (
      (normalized.logicalBytes === 0 && (normalized.layout !== "direct" || normalized.expectedChunks !== 0))
      || (normalized.logicalBytes > 0 && normalized.layout === "direct" && normalized.expectedChunks !== 1)
      || (normalized.logicalBytes > 0 && normalized.layout === "chunked" && normalized.expectedChunks <= 0)
    ) {
      throw new ObjectOperationIntentConflictError("OBJECT_INTENT_SHAPE_INVALID");
    }

    const inserted = await this.sql.query<Row>(
      `INSERT INTO tgs_object_operation_intents (
         operation_id, operation_kind, object_id, version, expected_chunks,
         logical_bytes, sha256, encryption_profile, encryption_key_id, layout
       )
       SELECT op.operation_id, 'OBJECT_PUT', o.object_id, $3, $4, $5, $6, $7, $8, $9
       FROM tgs_operations op
       JOIN tgs_objects o
         ON o.object_id = $2 AND o.tenant_id = op.tenant_id AND o.namespace_id = op.namespace_id
       WHERE op.operation_id = $1 AND op.operation_kind = 'OBJECT_PUT'
         AND op.state IN ('PENDING','FAILED_RETRYABLE','DELIVERING','AMBIGUOUS_PROVIDER_ACK')
         AND o.state IN ('STAGING','ACTIVE')
       ON CONFLICT DO NOTHING
       RETURNING ${SELECT_COLUMNS}`,
      [
        normalized.operationId,
        normalized.objectId,
        normalized.version,
        normalized.expectedChunks,
        normalized.logicalBytes,
        normalized.sha256,
        normalized.encryption.profile,
        normalized.encryption.keyId ?? null,
        normalized.layout,
      ],
    );
    if (inserted.rows[0]) return intentFromRow(inserted.rows[0]) as ObjectPutOperationIntent;
    const existing = await this.get(normalized.operationId);
    if (existing?.kind === "OBJECT_PUT" && putEqual(existing, normalized)) return existing;
    if (existing) throw new ObjectOperationIntentConflictError("OBJECT_INTENT_REPLAY_MISMATCH");
    throw new ObjectOperationIntentConflictError("OBJECT_INTENT_TARGET_INVALID_OR_OWNED");
  }

  async reserveDelete(input: {
    operationId: string;
    objectId: string;
    version: number;
    expectedChunks: number;
  }): Promise<ObjectDeleteOperationIntent> {
    const normalized: Omit<ObjectDeleteOperationIntent, "createdAt"> = {
      operationId: uuid(input.operationId, "OPERATION_ID_INVALID"),
      kind: "OBJECT_DELETE",
      objectId: uuid(input.objectId, "OBJECT_ID_INVALID"),
      version: positiveInt(input.version, "OBJECT_VERSION_INVALID"),
      expectedChunks: nonNegativeInt(input.expectedChunks, "OBJECT_INTENT_CHUNK_COUNT_INVALID"),
    };
    const inserted = await this.sql.query<Row>(
      `INSERT INTO tgs_object_operation_intents (
         operation_id, operation_kind, object_id, version, expected_chunks
       )
       SELECT op.operation_id, 'OBJECT_DELETE', o.object_id, $3, $4
       FROM tgs_operations op
       JOIN tgs_objects o
         ON o.object_id = $2 AND o.tenant_id = op.tenant_id AND o.namespace_id = op.namespace_id
       WHERE op.operation_id = $1 AND op.operation_kind = 'OBJECT_DELETE'
         AND op.state IN ('PENDING','FAILED_RETRYABLE','DELIVERING','AMBIGUOUS_PROVIDER_ACK','TELEGRAM_COMMITTED','INDEX_PENDING')
         AND o.state IN ('ACTIVE','TOMBSTONED','DELETED')
       ON CONFLICT DO NOTHING
       RETURNING ${SELECT_COLUMNS}`,
      [normalized.operationId, normalized.objectId, normalized.version, normalized.expectedChunks],
    );
    if (inserted.rows[0]) return intentFromRow(inserted.rows[0]) as ObjectDeleteOperationIntent;
    const existing = await this.get(normalized.operationId);
    if (existing?.kind === "OBJECT_DELETE" && deleteEqual(existing, normalized)) return existing;
    if (existing) throw new ObjectOperationIntentConflictError("OBJECT_INTENT_REPLAY_MISMATCH");
    throw new ObjectOperationIntentConflictError("OBJECT_INTENT_TARGET_INVALID_OR_OWNED");
  }
}
