import { SEVERITIES, Severity } from "../types";
import { VNextEventDocument } from "./vnext-event";

export type VNextEventSearchCriteria = {
  tenantId: string;
  namespaceId: string;
  query: string;
  routeKey?: string;
  severity?: Severity;
  from?: string;
  to?: string;
  limit: number;
  offset: number;
};

export type VNextEventSearchResult = {
  hits: VNextEventDocument[];
  estimatedTotalHits: number;
};

export interface VNextEventSearchReader {
  search(criteria: VNextEventSearchCriteria): Promise<VNextEventSearchResult>;
}

export interface VNextMeiliSearchIndex {
  search(query: string, options: {
    filter: string;
    sort: readonly string[];
    limit: number;
    offset: number;
  }): Promise<{
    hits?: unknown[];
    estimatedTotalHits?: unknown;
  }>;
}

export interface VNextMeiliSearchClient {
  index(uid: string): VNextMeiliSearchIndex;
}

export class VNextEventSearchError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextEventSearchError";
  }
}

function required(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new VNextEventSearchError(code);
  return value.trim();
}

function optional(value: unknown, code: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return required(value, code);
}

function timestamp(value: unknown, code: string): string | undefined {
  const text = optional(value, code);
  if (text === undefined) return undefined;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) throw new VNextEventSearchError(code);
  return parsed.toISOString();
}

function severity(value: unknown): Severity | undefined {
  if (value === undefined || value === null) return undefined;
  const normalized = required(value, "SEARCH_SEVERITY_INVALID");
  if (!SEVERITIES.includes(normalized as Severity)) {
    throw new VNextEventSearchError("SEARCH_SEVERITY_INVALID");
  }
  return normalized as Severity;
}

function positiveInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new VNextEventSearchError(code);
  return parsed;
}

function nonNegativeInt(value: unknown, code: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new VNextEventSearchError(code);
  return parsed;
}

function filterLiteral(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function documentFromHit(value: unknown): VNextEventDocument {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new VNextEventSearchError("SEARCH_HIT_INVALID");
  }
  const hit = value as Record<string, unknown>;
  const hitSeverity = severity(hit.severity);
  if (!hitSeverity) throw new VNextEventSearchError("SEARCH_HIT_INVALID");
  const hitTimestamp = timestamp(hit.timestamp, "SEARCH_HIT_INVALID");
  if (!hitTimestamp) throw new VNextEventSearchError("SEARCH_HIT_INVALID");
  return {
    id: required(hit.id, "SEARCH_HIT_INVALID"),
    tenant_id: required(hit.tenant_id, "SEARCH_HIT_INVALID"),
    namespace_id: required(hit.namespace_id, "SEARCH_HIT_INVALID"),
    route_key: required(hit.route_key, "SEARCH_HIT_INVALID"),
    severity: hitSeverity,
    message: required(hit.message, "SEARCH_HIT_INVALID"),
    timestamp: hitTimestamp,
    hash: required(hit.hash, "SEARCH_HIT_INVALID"),
  };
}

function normalizeCriteria(input: VNextEventSearchCriteria): VNextEventSearchCriteria {
  const from = timestamp(input.from, "SEARCH_FROM_INVALID");
  const to = timestamp(input.to, "SEARCH_TO_INVALID");
  if (from && to && from > to) throw new VNextEventSearchError("SEARCH_TIME_RANGE_INVALID");
  return {
    tenantId: required(input.tenantId, "TENANT_ID_REQUIRED"),
    namespaceId: required(input.namespaceId, "NAMESPACE_ID_REQUIRED"),
    query: typeof input.query === "string" ? input.query : "",
    routeKey: optional(input.routeKey, "SEARCH_ROUTE_KEY_INVALID"),
    severity: severity(input.severity),
    from,
    to,
    limit: positiveInt(input.limit, "SEARCH_LIMIT_INVALID"),
    offset: nonNegativeInt(input.offset, "SEARCH_OFFSET_INVALID"),
  };
}

/**
 * Generic vNext event search reader over rebuildable Meili state.
 * Tenant/namespace isolation is always included in the filter and cannot be
 * supplied by the public caller independently from its authenticated principal.
 */
export class VNextMeiliEventSearchReader implements VNextEventSearchReader {
  private readonly indexName: string;

  constructor(
    private readonly client: VNextMeiliSearchClient,
    indexName: string,
  ) {
    this.indexName = required(indexName, "VNEXT_MEILI_INDEX_REQUIRED");
  }

  async search(input: VNextEventSearchCriteria): Promise<VNextEventSearchResult> {
    const criteria = normalizeCriteria(input);
    const filters = [
      `tenant_id = ${filterLiteral(criteria.tenantId)}`,
      `namespace_id = ${filterLiteral(criteria.namespaceId)}`,
    ];
    if (criteria.routeKey) filters.push(`route_key = ${filterLiteral(criteria.routeKey)}`);
    if (criteria.severity) filters.push(`severity = ${filterLiteral(criteria.severity)}`);
    if (criteria.from) filters.push(`timestamp >= ${filterLiteral(criteria.from)}`);
    if (criteria.to) filters.push(`timestamp <= ${filterLiteral(criteria.to)}`);

    const result = await this.client.index(this.indexName).search(criteria.query, {
      filter: filters.join(" AND "),
      sort: ["timestamp:desc"],
      limit: criteria.limit,
      offset: criteria.offset,
    });
    const hits = Array.isArray(result.hits) ? result.hits.map(documentFromHit) : [];
    assertSearchScope(hits, criteria);
    const estimated = Number(result.estimatedTotalHits);
    return {
      hits,
      estimatedTotalHits: Number.isSafeInteger(estimated) && estimated >= 0 ? estimated : hits.length,
    };
  }
}

/** Derived search state is not an authorization boundary. Reject contaminated results. */
export function assertSearchScope(hits: readonly VNextEventDocument[], criteria: VNextEventSearchCriteria): void {
  if (hits.some(hit => hit.tenant_id !== criteria.tenantId
    || hit.namespace_id !== criteria.namespaceId
    || (criteria.routeKey !== undefined && hit.route_key !== criteria.routeKey))) {
    throw new VNextEventSearchError("SEARCH_SCOPE_MISMATCH");
  }
}
