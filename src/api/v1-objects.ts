import { Router, raw } from "express";
import { IdempotencyConflictError } from "../control/operation-ledger";
import { ObjectOperationIntentConflictError } from "../storage/postgres-object-operation-intent-store";
import { VNextRuntimeGateError } from "../runtime/vnext-runtime";
import { VNextObjectReadCoordinatorError } from "../runtime/vnext-object-read-coordinator";
import { VNextReplicaReadError } from "../runtime/vnext-resilient-object-reader";
import {
  ApiCredentialError,
  ApiCredentialPrincipal,
} from "../providers/api-credential-service";

export interface V1ObjectCredentialAuthenticator {
  authenticate(tokenInput: string, requiredScope?: string): Promise<ApiCredentialPrincipal>;
}

export type V1ObjectRange =
  | { start: number; end?: number }
  | { suffixBytes: number };

export type V1ObjectRecordResult = {
  objectId: string;
  state: string;
  currentVersion: number;
  duplicate: boolean;
};

export type V1ObjectWriteResult = {
  status: "committed" | "reconciliation_required" | "retryable_failure";
  objectId: string;
  version?: number;
  logicalBytes?: number;
  sha256?: string;
  duplicate?: boolean;
  code?: string;
  retryAfterMs?: number;
};

export type V1ObjectReadResult = {
  objectId: string;
  version: number;
  logicalBytes: number;
  sha256: string;
  bytes: Buffer;
  contentType?: string;
  range?: { start: number; end: number; total: number };
};

export type V1ObjectDeleteResult = {
  status: "deleted" | "accepted";
  objectId: string;
  duplicate: boolean;
};

export interface V1ObjectRuntime {
  register(input: {
    tenantId: string;
    namespaceId: string;
    objectKey: string;
    idempotencyKey: string;
  }): Promise<V1ObjectRecordResult>;
  write(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
    bytes: Buffer;
    contentType?: string;
    idempotencyKey: string;
  }): Promise<V1ObjectWriteResult>;
  read(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
    range?: V1ObjectRange;
  }): Promise<V1ObjectReadResult>;
  remove(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
    idempotencyKey: string;
  }): Promise<V1ObjectDeleteResult>;
}

export type V1ObjectRequest = {
  authorization?: string;
  idempotencyKey?: string;
  objectId?: string;
  range?: string;
  contentType?: string;
  body?: unknown;
};

export type V1ObjectResponse = {
  statusCode: number;
  headers?: Record<string, string>;
  body: Record<string, unknown> | Buffer;
};

export class V1ObjectApiError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    public readonly retryAfterMs?: number,
  ) {
    super(code);
    this.name = "V1ObjectApiError";
  }
}

function bearerToken(value: string | undefined): string {
  const header = value?.trim() ?? "";
  if (!header.startsWith("Bearer ")) throw new ApiCredentialError("API_CREDENTIAL_TOKEN_REQUIRED");
  const token = header.slice("Bearer ".length).trim();
  if (!token) throw new ApiCredentialError("API_CREDENTIAL_TOKEN_REQUIRED");
  return token;
}

function requiredString(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new V1ObjectApiError(code, 422);
  return value.trim();
}

function uuid(value: unknown): string {
  const normalized = requiredString(value, "OBJECT_ID_REQUIRED").toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalized)) {
    throw new V1ObjectApiError("OBJECT_ID_INVALID", 422);
  }
  return normalized;
}

function idempotencyKey(value: string | undefined): string {
  return requiredString(value, "IDEMPOTENCY_KEY_REQUIRED");
}

function parseRange(value: string | undefined): V1ObjectRange | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim();
  const match = /^bytes=(\d*)-(\d*)$/.exec(normalized);
  if (!match || (!match[1] && !match[2])) throw new V1ObjectApiError("OBJECT_RANGE_INVALID", 416);
  if (!match[1]) {
    const suffixBytes = Number(match[2]);
    if (!Number.isSafeInteger(suffixBytes) || suffixBytes <= 0) {
      throw new V1ObjectApiError("OBJECT_RANGE_INVALID", 416);
    }
    return { suffixBytes };
  }
  const start = Number(match[1]);
  if (!Number.isSafeInteger(start) || start < 0) throw new V1ObjectApiError("OBJECT_RANGE_INVALID", 416);
  if (!match[2]) return { start };
  const end = Number(match[2]);
  if (!Number.isSafeInteger(end) || end < start) throw new V1ObjectApiError("OBJECT_RANGE_INVALID", 416);
  return { start, end };
}

function responseForWrite(result: V1ObjectWriteResult): V1ObjectResponse {
  const body = {
    status: result.status,
    object_id: result.objectId,
    ...(result.version === undefined ? {} : { version: result.version }),
    ...(result.logicalBytes === undefined ? {} : { logical_bytes: result.logicalBytes }),
    ...(result.sha256 === undefined ? {} : { sha256: result.sha256 }),
    ...(result.duplicate === undefined ? {} : { duplicate: result.duplicate }),
    ...(result.code === undefined ? {} : { code: result.code }),
    ...(result.retryAfterMs === undefined ? {} : { retry_after_ms: result.retryAfterMs }),
  };
  if (result.status === "committed") {
    return { statusCode: result.duplicate ? 200 : 201, body };
  }
  if (result.status === "reconciliation_required") return { statusCode: 202, body };
  return {
    statusCode: result.retryAfterMs === undefined ? 503 : 429,
    ...(result.retryAfterMs === undefined
      ? {}
      : { headers: { "retry-after": String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))) } }),
    body,
  };
}

function errorResponse(error: unknown): V1ObjectResponse {
  if (error instanceof ApiCredentialError) {
    if (error.code === "API_CREDENTIAL_SCOPE_FORBIDDEN") {
      return { statusCode: 403, body: { status: "rejected", code: error.code } };
    }
    return { statusCode: 401, body: { status: "rejected", code: "API_CREDENTIAL_UNAUTHORIZED" } };
  }
  if (error instanceof IdempotencyConflictError) {
    return { statusCode: 409, body: { status: "rejected", code: "IDEMPOTENCY_CONFLICT" } };
  }
  if (error instanceof ObjectOperationIntentConflictError) {
    return { statusCode: 409, body: { status: "rejected", code: "OBJECT_OPERATION_CONFLICT" } };
  }
  if (error instanceof VNextRuntimeGateError) {
    return { statusCode: 503, body: { status: "unavailable", code: error.code } };
  }
  if (error instanceof VNextObjectReadCoordinatorError || error instanceof VNextReplicaReadError) {
    if (error.code === "OBJECT_NOT_FOUND") {
      return { statusCode: 404, body: { status: "rejected", code: error.code } };
    }
    if (error.code === "OBJECT_RANGE_INVALID" || error.code === "OBJECT_RANGE_NOT_SATISFIABLE") {
      return { statusCode: 416, body: { status: "rejected", code: error.code } };
    }
    return { statusCode: 503, body: { status: "unavailable", code: "OBJECT_READ_UNAVAILABLE" } };
  }
  if (error instanceof V1ObjectApiError) {
    return {
      statusCode: error.statusCode,
      ...(error.retryAfterMs === undefined
        ? {}
        : { headers: { "retry-after": String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))) } }),
      body: {
        status: error.statusCode >= 500 ? "unavailable" : "rejected",
        code: error.code,
        ...(error.retryAfterMs === undefined ? {} : { retry_after_ms: error.retryAfterMs }),
      },
    };
  }
  return { statusCode: 500, body: { status: "failed", code: "INTERNAL_ERROR" } };
}

export class V1ObjectApi {
  private readonly maxObjectBytes: number;

  constructor(
    private readonly credentials: V1ObjectCredentialAuthenticator,
    private readonly runtime: V1ObjectRuntime,
    maxObjectBytes: number,
  ) {
    if (!Number.isSafeInteger(maxObjectBytes) || maxObjectBytes <= 0) {
      throw new Error("OBJECT_MAX_BYTES_INVALID");
    }
    this.maxObjectBytes = maxObjectBytes;
  }

  async register(request: V1ObjectRequest): Promise<V1ObjectResponse> {
    try {
      const principal = await this.credentials.authenticate(bearerToken(request.authorization), "object:write");
      if (typeof request.body !== "object" || request.body === null || Array.isArray(request.body)) {
        throw new V1ObjectApiError("OBJECT_REQUEST_INVALID", 422);
      }
      const body = request.body as Record<string, unknown>;
      if (body.tenant_id !== undefined || body.namespace_id !== undefined) {
        throw new V1ObjectApiError("CALLER_IDENTITY_OVERRIDE_FORBIDDEN", 422);
      }
      const result = await this.runtime.register({
        tenantId: principal.tenantId,
        namespaceId: principal.namespaceId,
        objectKey: requiredString(body.object_key, "OBJECT_KEY_REQUIRED"),
        idempotencyKey: idempotencyKey(request.idempotencyKey),
      });
      return {
        statusCode: result.duplicate ? 200 : 201,
        body: {
          status: "ok",
          object_id: result.objectId,
          state: result.state,
          current_version: result.currentVersion,
          duplicate: result.duplicate,
        },
      };
    } catch (error) {
      return errorResponse(error);
    }
  }

  async write(request: V1ObjectRequest): Promise<V1ObjectResponse> {
    try {
      const principal = await this.credentials.authenticate(bearerToken(request.authorization), "object:write");
      const objectId = uuid(request.objectId);
      if (!Buffer.isBuffer(request.body)) throw new V1ObjectApiError("OBJECT_BODY_BINARY_REQUIRED", 422);
      if (request.body.length > this.maxObjectBytes) throw new V1ObjectApiError("OBJECT_TOO_LARGE", 413);
      const contentType = request.contentType?.trim() || undefined;
      return responseForWrite(await this.runtime.write({
        tenantId: principal.tenantId,
        namespaceId: principal.namespaceId,
        objectId,
        bytes: request.body,
        contentType,
        idempotencyKey: idempotencyKey(request.idempotencyKey),
      }));
    } catch (error) {
      return errorResponse(error);
    }
  }

  async read(request: V1ObjectRequest): Promise<V1ObjectResponse> {
    try {
      const principal = await this.credentials.authenticate(bearerToken(request.authorization), "object:read");
      const result = await this.runtime.read({
        tenantId: principal.tenantId,
        namespaceId: principal.namespaceId,
        objectId: uuid(request.objectId),
        range: parseRange(request.range),
      });
      const headers: Record<string, string> = {
        "accept-ranges": "bytes",
        "content-length": String(result.bytes.length),
        "content-type": result.contentType ?? "application/octet-stream",
        etag: `"${result.sha256}"`,
        "x-tgs-object-id": result.objectId,
        "x-tgs-object-version": String(result.version),
        "x-tgs-object-bytes": String(result.logicalBytes),
      };
      if (result.range) {
        headers["content-range"] = `bytes ${result.range.start}-${result.range.end}/${result.range.total}`;
      }
      return { statusCode: result.range ? 206 : 200, headers, body: result.bytes };
    } catch (error) {
      return errorResponse(error);
    }
  }

  async remove(request: V1ObjectRequest): Promise<V1ObjectResponse> {
    try {
      const principal = await this.credentials.authenticate(bearerToken(request.authorization), "object:write");
      const result = await this.runtime.remove({
        tenantId: principal.tenantId,
        namespaceId: principal.namespaceId,
        objectId: uuid(request.objectId),
        idempotencyKey: idempotencyKey(request.idempotencyKey),
      });
      return {
        statusCode: result.status === "deleted" ? 200 : 202,
        body: {
          status: result.status,
          object_id: result.objectId,
          duplicate: result.duplicate,
        },
      };
    } catch (error) {
      return errorResponse(error);
    }
  }
}

export function createV1ObjectRouter(api: V1ObjectApi, maxObjectBytes: number): Router {
  if (!Number.isSafeInteger(maxObjectBytes) || maxObjectBytes <= 0) {
    throw new Error("OBJECT_MAX_BYTES_INVALID");
  }
  const router = Router();
  router.post("/objects", async (req, res) => {
    const result = await api.register({
      authorization: req.header("authorization") ?? undefined,
      idempotencyKey: req.header("idempotency-key") ?? undefined,
      body: req.body,
    });
    for (const [name, value] of Object.entries(result.headers ?? {})) res.setHeader(name, value);
    res.status(result.statusCode).json(result.body);
  });
  router.put(
    "/objects/:objectId/content",
    raw({ type: "application/octet-stream", limit: maxObjectBytes }),
    async (req, res) => {
      const result = await api.write({
        authorization: req.header("authorization") ?? undefined,
        idempotencyKey: req.header("idempotency-key") ?? undefined,
        objectId: req.params.objectId,
        contentType: req.header("content-type") ?? undefined,
        body: req.body,
      });
      for (const [name, value] of Object.entries(result.headers ?? {})) res.setHeader(name, value);
      res.status(result.statusCode).json(result.body);
    },
  );
  router.get("/objects/:objectId/content", async (req, res) => {
    const result = await api.read({
      authorization: req.header("authorization") ?? undefined,
      objectId: req.params.objectId,
      range: req.header("range") ?? undefined,
    });
    for (const [name, value] of Object.entries(result.headers ?? {})) res.setHeader(name, value);
    if (Buffer.isBuffer(result.body)) {
      res.status(result.statusCode).send(result.body);
      return;
    }
    res.status(result.statusCode).json(result.body);
  });
  router.delete("/objects/:objectId", async (req, res) => {
    const result = await api.remove({
      authorization: req.header("authorization") ?? undefined,
      idempotencyKey: req.header("idempotency-key") ?? undefined,
      objectId: req.params.objectId,
    });
    for (const [name, value] of Object.entries(result.headers ?? {})) res.setHeader(name, value);
    res.status(result.statusCode).json(result.body);
  });
  return router;
}
