import { createHash, randomUUID } from "crypto";

export type OperationKind =
  | "EVENT_INGEST"
  | "OBJECT_PUT"
  | "OBJECT_DELETE"
  | "RECONCILE";

export type OperationState =
  | "PENDING"
  | "DELIVERING"
  | "TELEGRAM_COMMITTED"
  | "INDEX_PENDING"
  | "COMPLETED"
  | "FAILED_RETRYABLE"
  | "AMBIGUOUS_PROVIDER_ACK";

export type TelegramLocator = {
  providerId: string;
  botSlotId: string;
  chatId: string;
  messageThreadId?: number;
  messageId: number;
  fileId?: string;
  fileUniqueId?: string;
  generation?: number;
  manifestVersion?: number;
};

export type OperationScope = {
  tenantId: string;
  namespaceId: string;
};

export type OperationRecord = {
  operationId: string;
  kind: OperationKind;
  scope: OperationScope;
  idempotencyKey: string;
  requestHash: string;
  state: OperationState;
  attemptCount: number;
  locator?: TelegramLocator;
  lastErrorCode?: string;
  createdAt: string;
  updatedAt: string;
};

export type BeginOperationInput = {
  kind: OperationKind;
  scope: OperationScope;
  idempotencyKey: string;
  requestHash: string;
  operationId?: string;
};

export type BeginOperationResult = {
  created: boolean;
  record: OperationRecord;
};

export type TransitionOperationInput = {
  operationId: string;
  expected: OperationState | OperationState[];
  to: OperationState;
  locator?: TelegramLocator;
  errorCode?: string;
  incrementAttempt?: boolean;
};

export type ListOperationsInput = {
  states: OperationState[];
  updatedBefore?: string;
  limit?: number;
};

export interface OperationLedger {
  begin(input: BeginOperationInput): Promise<BeginOperationResult>;
  get(operationId: string): Promise<OperationRecord | null>;
  list(input: ListOperationsInput): Promise<OperationRecord[]>;
  transition(input: TransitionOperationInput): Promise<OperationRecord>;
}

export class IdempotencyConflictError extends Error {
  constructor() {
    super("IDEMPOTENCY_KEY_PAYLOAD_MISMATCH");
    this.name = "IdempotencyConflictError";
  }
}

export class OperationStateConflictError extends Error {
  constructor(
    public readonly operationId: string,
    public readonly actual: OperationState,
    public readonly expected: OperationState[],
  ) {
    super("OPERATION_STATE_CONFLICT");
    this.name = "OperationStateConflictError";
  }
}

const ALLOWED_TRANSITIONS: Record<OperationState, ReadonlySet<OperationState>> = {
  PENDING: new Set(["DELIVERING", "FAILED_RETRYABLE"]),
  DELIVERING: new Set([
    "TELEGRAM_COMMITTED",
    "FAILED_RETRYABLE",
    "AMBIGUOUS_PROVIDER_ACK",
  ]),
  TELEGRAM_COMMITTED: new Set(["INDEX_PENDING", "COMPLETED"]),
  INDEX_PENDING: new Set(["INDEX_PENDING", "COMPLETED"]),
  COMPLETED: new Set(),
  FAILED_RETRYABLE: new Set(["FAILED_RETRYABLE", "DELIVERING"]),
  AMBIGUOUS_PROVIDER_ACK: new Set(["TELEGRAM_COMMITTED", "FAILED_RETRYABLE"]),
};

export function isOperationTransitionAllowed(
  from: OperationState,
  to: OperationState,
): boolean {
  return ALLOWED_TRANSITIONS[from].has(to);
}

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(code);
  return normalized;
}

function cloneLocator(locator: TelegramLocator | undefined): TelegramLocator | undefined {
  return locator ? { ...locator } : undefined;
}

function cloneRecord(record: OperationRecord): OperationRecord {
  return {
    ...record,
    scope: { ...record.scope },
    locator: cloneLocator(record.locator),
  };
}

export function normalizeTelegramLocator(locator: TelegramLocator): TelegramLocator {
  const providerId = required(locator.providerId, "PROVIDER_ID_REQUIRED");
  const botSlotId = required(locator.botSlotId, "BOT_SLOT_ID_REQUIRED");
  const chatId = required(locator.chatId, "CHAT_ID_REQUIRED");
  if (!Number.isSafeInteger(locator.messageId) || locator.messageId <= 0) {
    throw new Error("MESSAGE_ID_INVALID");
  }
  if (
    locator.messageThreadId !== undefined
    && (!Number.isSafeInteger(locator.messageThreadId) || locator.messageThreadId <= 0)
  ) {
    throw new Error("MESSAGE_THREAD_ID_INVALID");
  }
  if (
    locator.generation !== undefined
    && (!Number.isSafeInteger(locator.generation) || locator.generation <= 0)
  ) {
    throw new Error("GENERATION_INVALID");
  }
  if (
    locator.manifestVersion !== undefined
    && (!Number.isSafeInteger(locator.manifestVersion) || locator.manifestVersion <= 0)
  ) {
    throw new Error("MANIFEST_VERSION_INVALID");
  }
  return {
    ...locator,
    providerId,
    botSlotId,
    chatId,
    fileId: locator.fileId?.trim() || undefined,
    fileUniqueId: locator.fileUniqueId?.trim() || undefined,
  };
}

function canonicalJson(value: unknown, inArray = false): string | undefined {
  if (value === undefined || typeof value === "function" || typeof value === "symbol") {
    return inArray ? "null" : undefined;
  }
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("REQUEST_HASH_NON_FINITE_NUMBER");
    return JSON.stringify(value);
  }
  if (typeof value === "bigint") throw new Error("REQUEST_HASH_BIGINT_UNSUPPORTED");
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item, true) ?? "null").join(",")}]`;
  }
  if (typeof value === "object") {
    const object = value as Record<string, unknown>;
    const entries: string[] = [];
    for (const key of Object.keys(object).sort()) {
      const encoded = canonicalJson(object[key], false);
      if (encoded !== undefined) entries.push(`${JSON.stringify(key)}:${encoded}`);
    }
    return `{${entries.join(",")}}`;
  }
  throw new Error("REQUEST_HASH_VALUE_UNSUPPORTED");
}

export function hashOperationRequest(value: unknown): string {
  const canonical = canonicalJson(value);
  if (canonical === undefined) throw new Error("REQUEST_HASH_VALUE_REQUIRED");
  return createHash("sha256").update(canonical).digest("hex");
}

function idempotencyScopeKey(input: BeginOperationInput): string {
  return [
    required(input.scope.tenantId, "TENANT_ID_REQUIRED"),
    required(input.scope.namespaceId, "NAMESPACE_ID_REQUIRED"),
    input.kind,
    required(input.idempotencyKey, "IDEMPOTENCY_KEY_REQUIRED"),
  ].join("\u001f");
}

export function normalizeListOperationsInput(input: ListOperationsInput): {
  states: OperationState[];
  updatedBefore?: string;
  limit: number;
} {
  if (!Array.isArray(input.states) || input.states.length === 0) {
    throw new Error("OPERATION_STATES_REQUIRED");
  }
  const states = [...new Set(input.states)];
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 1000) {
    throw new Error("OPERATION_LIST_LIMIT_INVALID");
  }
  let updatedBefore: string | undefined;
  if (input.updatedBefore !== undefined) {
    const parsed = new Date(input.updatedBefore);
    if (Number.isNaN(parsed.getTime())) throw new Error("UPDATED_BEFORE_INVALID");
    updatedBefore = parsed.toISOString();
  }
  return { states, updatedBefore, limit };
}

/**
 * Deterministic test/reference implementation only.
 * Production vNext must use a durable ControlStore adapter (PostgreSQL target).
 */
export class InMemoryOperationLedger implements OperationLedger {
  private readonly records = new Map<string, OperationRecord>();
  private readonly idempotencyIndex = new Map<string, string>();

  async begin(input: BeginOperationInput): Promise<BeginOperationResult> {
    if (!/^[a-f0-9]{64}$/.test(input.requestHash)) throw new Error("REQUEST_HASH_INVALID");
    const key = idempotencyScopeKey(input);
    const existingId = this.idempotencyIndex.get(key);
    if (existingId) {
      const existing = this.records.get(existingId);
      if (!existing) throw new Error("LEDGER_INDEX_CORRUPT");
      if (existing.requestHash !== input.requestHash) throw new IdempotencyConflictError();
      return { created: false, record: cloneRecord(existing) };
    }

    const now = new Date().toISOString();
    const record: OperationRecord = {
      operationId: input.operationId ?? randomUUID(),
      kind: input.kind,
      scope: {
        tenantId: required(input.scope.tenantId, "TENANT_ID_REQUIRED"),
        namespaceId: required(input.scope.namespaceId, "NAMESPACE_ID_REQUIRED"),
      },
      idempotencyKey: required(input.idempotencyKey, "IDEMPOTENCY_KEY_REQUIRED"),
      requestHash: input.requestHash,
      state: "PENDING",
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    if (this.records.has(record.operationId)) throw new Error("OPERATION_ID_CONFLICT");
    this.records.set(record.operationId, record);
    this.idempotencyIndex.set(key, record.operationId);
    return { created: true, record: cloneRecord(record) };
  }

  async get(operationId: string): Promise<OperationRecord | null> {
    const record = this.records.get(operationId);
    return record ? cloneRecord(record) : null;
  }

  async list(input: ListOperationsInput): Promise<OperationRecord[]> {
    const normalized = normalizeListOperationsInput(input);
    const before = normalized.updatedBefore ? Date.parse(normalized.updatedBefore) : null;
    return [...this.records.values()]
      .filter((record) => normalized.states.includes(record.state))
      .filter((record) => before === null || Date.parse(record.updatedAt) <= before)
      .sort((left, right) => {
        const time = left.updatedAt.localeCompare(right.updatedAt);
        return time !== 0 ? time : left.operationId.localeCompare(right.operationId);
      })
      .slice(0, normalized.limit)
      .map(cloneRecord);
  }

  async transition(input: TransitionOperationInput): Promise<OperationRecord> {
    const current = this.records.get(input.operationId);
    if (!current) throw new Error("OPERATION_NOT_FOUND");
    const expected = Array.isArray(input.expected) ? input.expected : [input.expected];
    if (!expected.includes(current.state)) {
      throw new OperationStateConflictError(current.operationId, current.state, expected);
    }
    if (!isOperationTransitionAllowed(current.state, input.to)) {
      throw new Error(`OPERATION_TRANSITION_INVALID:${current.state}->${input.to}`);
    }

    const failureState =
      input.to === "FAILED_RETRYABLE"
      || input.to === "AMBIGUOUS_PROVIDER_ACK"
      || input.to === "INDEX_PENDING";
    const next: OperationRecord = {
      ...current,
      state: input.to,
      attemptCount: current.attemptCount + (input.incrementAttempt ? 1 : 0),
      locator: input.locator
        ? normalizeTelegramLocator(input.locator)
        : cloneLocator(current.locator),
      lastErrorCode: failureState
        ? required(input.errorCode ?? current.lastErrorCode ?? "OPERATION_FAILED", "ERROR_CODE_REQUIRED")
        : undefined,
      updatedAt: new Date().toISOString(),
    };
    this.records.set(next.operationId, next);
    return cloneRecord(next);
  }
}
