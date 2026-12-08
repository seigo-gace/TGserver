import test from "node:test";
import assert from "node:assert/strict";
import { ApiCredentialError, ApiCredentialPrincipal } from "../providers/api-credential-service";
import {
  VNextEventSearchCriteria,
  VNextEventSearchReader,
} from "../ingest/vnext-search";
import {
  V1EventSearchApi,
  V1SearchCredentialAuthenticator,
} from "./v1-search";

const principal: ApiCredentialPrincipal = {
  credentialId: "11111111-1111-4111-8111-111111111111",
  tenantId: "tenant-a",
  namespaceId: "events",
  scopes: ["event:read"],
};

class FakeCredentials implements V1SearchCredentialAuthenticator {
  requiredScope?: string;
  constructor(private readonly result: ApiCredentialPrincipal | Error = principal) {}
  async authenticate(_token: string, requiredScope?: string): Promise<ApiCredentialPrincipal> {
    this.requiredScope = requiredScope;
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }
}

class FakeReader implements VNextEventSearchReader {
  criteria?: VNextEventSearchCriteria;
  async search(criteria: VNextEventSearchCriteria) {
    this.criteria = criteria;
    return {
      estimatedTotalHits: 1,
      hits: [{
        id: "hash-1",
        tenant_id: criteria.tenantId,
        namespace_id: criteria.namespaceId,
        route_key: criteria.routeKey ?? "route-x",
        severity: "info" as const,
        message: "hello",
        timestamp: "2026-10-03T00:00:00.000Z",
        hash: "hash-1",
      }],
    };
  }
}

function request(query: Record<string, unknown> = {}) {
  return {
    authorization: "Bearer token",
    query: { limit: "25", ...query },
  };
}

test("event search binds tenant namespace to credential principal and enforces event read scope", async () => {
  const credentials = new FakeCredentials();
  const reader = new FakeReader();
  const response = await new V1EventSearchApi(credentials, reader, 100).search(request({
    q: "hello",
    route_key: "route-x",
    severity: "info",
    from: "2026-10-01T00:00:00Z",
    to: "2026-10-03T00:00:00Z",
    offset: "10",
  }));
  assert.equal(response.statusCode, 200);
  assert.equal(credentials.requiredScope, "event:read");
  assert.equal(reader.criteria?.tenantId, "tenant-a");
  assert.equal(reader.criteria?.namespaceId, "events");
  assert.equal(reader.criteria?.query, "hello");
  assert.equal(reader.criteria?.routeKey, "route-x");
  assert.equal(reader.criteria?.limit, 25);
  assert.equal(reader.criteria?.offset, 10);
});

test("search response exposes no tenant namespace or Telegram locator fields", async () => {
  const response = await new V1EventSearchApi(new FakeCredentials(), new FakeReader(), 100).search(request());
  assert.equal(response.statusCode, 200);
  const hits = response.body.hits as Array<Record<string, unknown>>;
  assert.equal(hits.length, 1);
  assert.equal("tenant_id" in hits[0], false);
  assert.equal("namespace_id" in hits[0], false);
  assert.equal("telegram_message_id" in hits[0], false);
  assert.equal("chat_id" in hits[0], false);
  assert.equal("message_id" in hits[0], false);
});

test("caller cannot override credential-bound identity", async () => {
  const reader = new FakeReader();
  const response = await new V1EventSearchApi(new FakeCredentials(), reader, 100).search(request({
    tenant_id: "other",
  }));
  assert.equal(response.statusCode, 422);
  assert.equal(response.body.code, "CALLER_IDENTITY_OVERRIDE_FORBIDDEN");
  assert.equal(reader.criteria, undefined);
});

test("search limit is explicit and bounded by injected policy", async () => {
  const api = new V1EventSearchApi(new FakeCredentials(), new FakeReader(), 100);
  const missing = await api.search({ authorization: "Bearer token", query: {} });
  assert.equal(missing.statusCode, 422);
  assert.equal(missing.body.code, "SEARCH_LIMIT_REQUIRED");
  const exceeded = await api.search(request({ limit: "101" }));
  assert.equal(exceeded.statusCode, 422);
  assert.equal(exceeded.body.code, "SEARCH_LIMIT_EXCEEDED");
});

test("credential errors map to 401/403", async () => {
  const unauthorized = await new V1EventSearchApi(
    new FakeCredentials(new ApiCredentialError("API_CREDENTIAL_UNAUTHORIZED")),
    new FakeReader(),
    100,
  ).search(request());
  assert.equal(unauthorized.statusCode, 401);

  const forbidden = await new V1EventSearchApi(
    new FakeCredentials(new ApiCredentialError("API_CREDENTIAL_SCOPE_FORBIDDEN")),
    new FakeReader(),
    100,
  ).search(request());
  assert.equal(forbidden.statusCode, 403);
});

test("API never returns out-of-scope hits even from a faulty reader", async () => {
  const reader: VNextEventSearchReader = { async search(criteria) {
    const result = await new FakeReader().search(criteria);
    result.hits[0].tenant_id = "other-tenant";
    return result;
  } };
  const result = await new V1EventSearchApi(new FakeCredentials(), reader, 100).search(request());
  assert.equal(result.statusCode, 503);
  assert.equal(result.body.code, "SEARCH_SCOPE_MISMATCH");
  assert.equal("hits" in result.body, false);
  assert.equal("estimated_total_hits" in result.body, false);
});
