import test from "node:test";
import assert from "node:assert/strict";
import {
  VNextMeiliEventSearchReader,
  VNextMeiliSearchClient,
  VNextMeiliSearchIndex,
} from "./vnext-search";

class FakeIndex implements VNextMeiliSearchIndex {
  query?: string;
  options?: {
    filter: string;
    sort: readonly string[];
    limit: number;
    offset: number;
  };
  result: { hits?: unknown[]; estimatedTotalHits?: unknown } = { hits: [], estimatedTotalHits: 0 };
  async search(query: string, options: {
    filter: string;
    sort: readonly string[];
    limit: number;
    offset: number;
  }) {
    this.query = query;
    this.options = options;
    return this.result;
  }
}

class FakeClient implements VNextMeiliSearchClient {
  readonly idx = new FakeIndex();
  indexName?: string;
  index(uid: string) {
    this.indexName = uid;
    return this.idx;
  }
}

test("search always binds tenant namespace and safely adds optional filters", async () => {
  const client = new FakeClient();
  const reader = new VNextMeiliEventSearchReader(client, "vnext-events");
  await reader.search({
    tenantId: "tenant-a",
    namespaceId: "events",
    query: "failure",
    routeKey: "route-\"x",
    severity: "error",
    from: "2026-10-01T00:00:00Z",
    to: "2026-10-03T00:00:00Z",
    limit: 25,
    offset: 50,
  });
  assert.equal(client.indexName, "vnext-events");
  assert.equal(client.idx.query, "failure");
  assert.equal(client.idx.options?.limit, 25);
  assert.equal(client.idx.options?.offset, 50);
  assert.deepEqual(client.idx.options?.sort, ["timestamp:desc"]);
  assert.match(client.idx.options?.filter ?? "", /tenant_id = "tenant-a"/);
  assert.match(client.idx.options?.filter ?? "", /namespace_id = "events"/);
  assert.match(client.idx.options?.filter ?? "", /route_key = "route-\\\"x"/);
  assert.match(client.idx.options?.filter ?? "", /severity = "error"/);
  assert.match(client.idx.options?.filter ?? "", /timestamp >= "2026-10-01T00:00:00.000Z"/);
  assert.match(client.idx.options?.filter ?? "", /timestamp <= "2026-10-03T00:00:00.000Z"/);
});

test("search result is projected to generic event fields only", async () => {
  const client = new FakeClient();
  client.idx.result = {
    estimatedTotalHits: 1,
    hits: [{
      id: "hash-1",
      tenant_id: "tenant-a",
      namespace_id: "events",
      route_key: "route-x",
      severity: "info",
      message: "hello",
      timestamp: "2026-10-03T00:00:00Z",
      hash: "hash-1",
      telegram_message_id: 901,
      chat_id: "-1001",
      message_id: 901,
    }],
  };
  const result = await new VNextMeiliEventSearchReader(client, "vnext-events").search({
    tenantId: "tenant-a",
    namespaceId: "events",
    query: "",
    limit: 10,
    offset: 0,
  });
  assert.equal(result.estimatedTotalHits, 1);
  assert.equal(result.hits.length, 1);
  assert.equal("telegram_message_id" in result.hits[0], false);
  assert.equal("chat_id" in result.hits[0], false);
  assert.equal("message_id" in result.hits[0], false);
});

test("invalid limits and inverted time range fail before provider search", async () => {
  const client = new FakeClient();
  const reader = new VNextMeiliEventSearchReader(client, "vnext-events");
  await assert.rejects(
    () => reader.search({ tenantId: "tenant-a", namespaceId: "events", query: "", limit: 0, offset: 0 }),
    (error: unknown) => error instanceof Error && error.message === "SEARCH_LIMIT_INVALID",
  );
  await assert.rejects(
    () => reader.search({
      tenantId: "tenant-a",
      namespaceId: "events",
      query: "",
      from: "2026-10-04T00:00:00Z",
      to: "2026-10-03T00:00:00Z",
      limit: 10,
      offset: 0,
    }),
    (error: unknown) => error instanceof Error && error.message === "SEARCH_TIME_RANGE_INVALID",
  );
  assert.equal(client.idx.query, undefined);
});

test("search rejects cross-tenant, cross-namespace and cross-route index hits", async () => {
  const client = new FakeClient();
  const reader = new VNextMeiliEventSearchReader(client, "vnext-events");
  const doc = { id: "id", tenant_id: "tenant-a", namespace_id: "events", route_key: "route-x", severity: "info", message: "hello", timestamp: "2026-10-03T00:00:00Z", hash: "hash" };
  for (const patch of [{ tenant_id: "other" }, { namespace_id: "other" }, { route_key: "other" }]) {
    client.idx.result = { hits: [{ ...doc, ...patch }], estimatedTotalHits: 1 };
    await assert.rejects(() => reader.search({ tenantId: "tenant-a", namespaceId: "events", routeKey: "route-x", query: "", limit: 10, offset: 0 }), /SEARCH_SCOPE_MISMATCH/);
  }
});
