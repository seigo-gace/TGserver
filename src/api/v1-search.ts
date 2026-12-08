import { Router } from "express";
import {
  ApiCredentialError,
  ApiCredentialPrincipal,
} from "../providers/api-credential-service";
import {
  VNextEventSearchCriteria,
  VNextEventSearchError,
  VNextEventSearchReader,
  assertSearchScope,
} from "../ingest/vnext-search";
import { SEVERITIES, Severity } from "../types";

export interface V1SearchCredentialAuthenticator {
  authenticate(tokenInput: string, requiredScope?: string): Promise<ApiCredentialPrincipal>;
}

export type V1SearchRequest = {
  authorization?: string;
  query: Record<string, unknown>;
};

export type V1SearchResponse = {
  statusCode: number;
  body: Record<string, unknown>;
};

function bearerToken(value: string | undefined): string {
  const header = value?.trim() ?? "";
  if (!header.startsWith("Bearer ")) throw new ApiCredentialError("API_CREDENTIAL_TOKEN_REQUIRED");
  const token = header.slice("Bearer ".length).trim();
  if (!token) throw new ApiCredentialError("API_CREDENTIAL_TOKEN_REQUIRED");
  return token;
}

function optionalText(value: unknown, code: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new VNextEventSearchError(code);
  const normalized = value.trim();
  if (!normalized) throw new VNextEventSearchError(code);
  return normalized;
}

function queryText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new VNextEventSearchError("SEARCH_QUERY_INVALID");
  return value;
}

function severity(value: unknown): Severity | undefined {
  const normalized = optionalText(value, "SEARCH_SEVERITY_INVALID");
  if (normalized === undefined) return undefined;
  if (!SEVERITIES.includes(normalized as Severity)) {
    throw new VNextEventSearchError("SEARCH_SEVERITY_INVALID");
  }
  return normalized as Severity;
}

function positiveInt(value: unknown, code: string): number {
  if (typeof value !== "string" && typeof value !== "number") throw new VNextEventSearchError(code);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new VNextEventSearchError(code);
  return parsed;
}

function offset(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== "string" && typeof value !== "number") {
    throw new VNextEventSearchError("SEARCH_OFFSET_INVALID");
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new VNextEventSearchError("SEARCH_OFFSET_INVALID");
  return parsed;
}

function isoTimestamp(value: unknown, code: string): string | undefined {
  const normalized = optionalText(value, code);
  if (normalized === undefined) return undefined;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) throw new VNextEventSearchError(code);
  return parsed.toISOString();
}

function errorResponse(error: unknown): V1SearchResponse {
  if (error instanceof ApiCredentialError) {
    if (error.code === "API_CREDENTIAL_SCOPE_FORBIDDEN") {
      return { statusCode: 403, body: { status: "rejected", code: error.code } };
    }
    return { statusCode: 401, body: { status: "rejected", code: "API_CREDENTIAL_UNAUTHORIZED" } };
  }
  if (error instanceof VNextEventSearchError) {
    if (error.code === "SEARCH_SCOPE_MISMATCH") {
      return { statusCode: 503, body: { status: "failed", code: "SEARCH_SCOPE_MISMATCH" } };
    }
    return { statusCode: 422, body: { status: "rejected", code: error.code } };
  }
  return { statusCode: 500, body: { status: "failed", code: "INTERNAL_ERROR" } };
}

export class V1EventSearchApi {
  private readonly maxLimit: number;

  constructor(
    private readonly credentials: V1SearchCredentialAuthenticator,
    private readonly reader: VNextEventSearchReader,
    maxLimit: number,
  ) {
    if (!Number.isSafeInteger(maxLimit) || maxLimit <= 0) {
      throw new Error("SEARCH_MAX_LIMIT_INVALID");
    }
    this.maxLimit = maxLimit;
  }

  async search(request: V1SearchRequest): Promise<V1SearchResponse> {
    try {
      const token = bearerToken(request.authorization);
      const principal = await this.credentials.authenticate(token, "event:read");
      if (request.query.tenant_id !== undefined || request.query.namespace_id !== undefined) {
        throw new VNextEventSearchError("CALLER_IDENTITY_OVERRIDE_FORBIDDEN");
      }
      const limit = positiveInt(request.query.limit, "SEARCH_LIMIT_REQUIRED");
      if (limit > this.maxLimit) throw new VNextEventSearchError("SEARCH_LIMIT_EXCEEDED");
      const criteria: VNextEventSearchCriteria = {
        tenantId: principal.tenantId,
        namespaceId: principal.namespaceId,
        query: queryText(request.query.q),
        routeKey: optionalText(request.query.route_key, "SEARCH_ROUTE_KEY_INVALID"),
        severity: severity(request.query.severity),
        from: isoTimestamp(request.query.from, "SEARCH_FROM_INVALID"),
        to: isoTimestamp(request.query.to, "SEARCH_TO_INVALID"),
        limit,
        offset: offset(request.query.offset),
      };
      if (criteria.from && criteria.to && criteria.from > criteria.to) {
        throw new VNextEventSearchError("SEARCH_TIME_RANGE_INVALID");
      }
      const result = await this.reader.search(criteria);
      assertSearchScope(result.hits, criteria);
      return {
        statusCode: 200,
        body: {
          status: "ok",
          estimated_total_hits: result.estimatedTotalHits,
          limit: criteria.limit,
          offset: criteria.offset,
          hits: result.hits.map((hit) => ({
            id: hit.id,
            route_key: hit.route_key,
            severity: hit.severity,
            message: hit.message,
            timestamp: hit.timestamp,
            hash: hit.hash,
          })),
        },
      };
    } catch (error) {
      return errorResponse(error);
    }
  }
}

export function createV1EventSearchRouter(api: V1EventSearchApi): Router {
  const router = Router();
  router.get("/events/search", async (req, res) => {
    const result = await api.search({
      authorization: req.header("authorization") ?? undefined,
      query: req.query as Record<string, unknown>,
    });
    res.status(result.statusCode).json(result.body);
  });
  return router;
}
