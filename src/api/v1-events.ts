import { Router } from "express";
import {
  ApiCredentialError,
  ApiCredentialPrincipal,
} from "../providers/api-credential-service";
import {
  IdempotencyConflictError,
  VNextIngestInput,
  VNextIngestResult,
} from "../ingest/vnext-pipeline";
import {
  normalizeVNextEventEntry,
  VNextEventValidationError,
} from "../ingest/vnext-event";
import {
  normalizeSchedulerOperationClass,
  SchedulerOperationClass,
} from "../scheduler/operation-class";
import { VNextRuntimeGateError } from "../runtime/vnext-runtime";

export interface V1CredentialAuthenticator {
  authenticate(tokenInput: string, requiredScope?: string): Promise<ApiCredentialPrincipal>;
}

export interface V1EventRuntime {
  ingest(input: VNextIngestInput): Promise<VNextIngestResult>;
}

export type V1EventRequest = {
  authorization?: string;
  idempotencyKey?: string;
  body: unknown;
};

export type V1EventResponse = {
  statusCode: number;
  headers?: Record<string, string>;
  body: Record<string, unknown>;
};

function requiredString(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

function bearerToken(value: string | undefined): string {
  const header = value?.trim() ?? "";
  if (!header.startsWith("Bearer ")) throw new ApiCredentialError("API_CREDENTIAL_TOKEN_REQUIRED");
  const token = header.slice("Bearer ".length).trim();
  if (!token) throw new ApiCredentialError("API_CREDENTIAL_TOKEN_REQUIRED");
  return token;
}

function eventOperationClass(value: unknown): SchedulerOperationClass {
  const operationClass = normalizeSchedulerOperationClass(value);
  if (operationClass !== "EVENT_HIGH" && operationClass !== "EVENT_NORMAL") {
    throw new Error("EVENT_OPERATION_CLASS_INVALID");
  }
  return operationClass;
}

function priority(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error("EVENT_PRIORITY_INVALID");
  return parsed;
}

function responseForResult(result: VNextIngestResult): V1EventResponse {
  switch (result.status) {
    case "committed":
      return {
        statusCode: result.duplicate ? 200 : 201,
        body: {
          status: result.status,
          operation_id: result.operationId,
          hash: result.hash,
          duplicate: result.duplicate,
        },
      };
    case "committed_index_pending":
      return {
        statusCode: 202,
        body: {
          status: result.status,
          operation_id: result.operationId,
          hash: result.hash,
          duplicate: result.duplicate,
        },
      };
    case "retryable_failure": {
      const retryAfterMs = result.retryAfterMs;
      return {
        statusCode: retryAfterMs === undefined ? 503 : 429,
        ...(retryAfterMs === undefined
          ? {}
          : { headers: { "retry-after": String(Math.max(1, Math.ceil(retryAfterMs / 1000))) } }),
        body: {
          status: result.status,
          operation_id: result.operationId,
          hash: result.hash,
          code: result.code,
          ...(retryAfterMs === undefined ? {} : { retry_after_ms: retryAfterMs }),
        },
      };
    }
    case "reconciliation_required":
      return {
        statusCode: 202,
        body: {
          status: result.status,
          operation_id: result.operationId,
          hash: result.hash,
          code: result.code,
        },
      };
    default: {
      const exhaustive: never = result;
      throw new Error(`VNEXT_EVENT_RESULT_UNHANDLED:${String(exhaustive)}`);
    }
  }
}

function errorResponse(error: unknown): V1EventResponse {
  if (error instanceof ApiCredentialError) {
    if (error.code === "API_CREDENTIAL_SCOPE_FORBIDDEN") {
      return { statusCode: 403, body: { status: "rejected", code: error.code } };
    }
    return { statusCode: 401, body: { status: "rejected", code: "API_CREDENTIAL_UNAUTHORIZED" } };
  }
  if (error instanceof IdempotencyConflictError) {
    return { statusCode: 409, body: { status: "rejected", code: "IDEMPOTENCY_CONFLICT" } };
  }
  if (error instanceof VNextEventValidationError) {
    return { statusCode: 422, body: { status: "rejected", code: error.code } };
  }
  if (error instanceof VNextRuntimeGateError) {
    return { statusCode: 503, body: { status: "unavailable", code: error.code } };
  }
  if (error instanceof Error && [
    "ROUTE_KEY_REQUIRED",
    "IDEMPOTENCY_KEY_REQUIRED",
    "SCHEDULER_OPERATION_CLASS_INVALID",
    "EVENT_OPERATION_CLASS_INVALID",
    "EVENT_PRIORITY_INVALID",
    "CALLER_IDENTITY_OVERRIDE_FORBIDDEN",
  ].includes(error.message)) {
    return { statusCode: 422, body: { status: "rejected", code: error.message } };
  }
  return { statusCode: 500, body: { status: "failed", code: "INTERNAL_ERROR" } };
}

export class V1EventApi {
  constructor(
    private readonly credentials: V1CredentialAuthenticator,
    private readonly runtime: V1EventRuntime,
  ) {}

  async submit(request: V1EventRequest): Promise<V1EventResponse> {
    try {
      const token = bearerToken(request.authorization);
      const principal = await this.credentials.authenticate(token, "event:write");
      if (typeof request.body !== "object" || request.body === null || Array.isArray(request.body)) {
        throw new VNextEventValidationError("EVENT_REQUEST_INVALID");
      }
      const body = request.body as Record<string, unknown>;
      if (body.tenant_id !== undefined || body.namespace_id !== undefined) {
        throw new Error("CALLER_IDENTITY_OVERRIDE_FORBIDDEN");
      }
      const input: VNextIngestInput = {
        tenantId: principal.tenantId,
        namespaceId: principal.namespaceId,
        routeKey: requiredString(body.route_key, "ROUTE_KEY_REQUIRED"),
        operationClass: eventOperationClass(body.operation_class),
        priority: priority(body.priority),
        idempotencyKey: requiredString(request.idempotencyKey, "IDEMPOTENCY_KEY_REQUIRED"),
        entry: normalizeVNextEventEntry(body.event),
      };
      return responseForResult(await this.runtime.ingest(input));
    } catch (error) {
      return errorResponse(error);
    }
  }
}

export function createV1EventRouter(api: V1EventApi): Router {
  const router = Router();
  router.post("/events", async (req, res) => {
    const result = await api.submit({
      authorization: req.header("authorization") ?? undefined,
      idempotencyKey: req.header("idempotency-key") ?? undefined,
      body: req.body,
    });
    for (const [name, value] of Object.entries(result.headers ?? {})) res.setHeader(name, value);
    res.status(result.statusCode).json(result.body);
  });
  return router;
}
