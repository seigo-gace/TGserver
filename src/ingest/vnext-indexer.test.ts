import test from "node:test";
import assert from "node:assert/strict";
import {
  VNextMeiliClient,
  VNextMeiliEventIndexWriter,
  VNextMeiliIndex,
} from "./vnext-indexer";
import { VNextEventDocument } from "./vnext-event";

class FakeIndex implements VNextMeiliIndex {
  added: VNextEventDocument[][] = [];
  filterable: readonly string[] = [];
  sortable: readonly string[] = [];
  async addDocuments(documents: readonly VNextEventDocument[]) {
    this.added.push(documents.map((document) => ({ ...document })));
    return { taskUid: 1 };
  }
  async updateFilterableAttributes(attributes: readonly string[]) {
    this.filterable = [...attributes];
    return { taskUid: 2 };
  }
  async updateSortableAttributes(attributes: readonly string[]) {
    this.sortable = [...attributes];
    return { taskUid: 3 };
  }
}

class FakeClient implements VNextMeiliClient {
  readonly idx = new FakeIndex();
  created: string[] = [];
  createError?: unknown;
  async createIndex(uid: string) {
    this.created.push(uid);
    if (this.createError) throw this.createError;
    return { taskUid: 1 };
  }
  index(_uid: string) { return this.idx; }
}

const document: VNextEventDocument = {
  id: "hash-1",
  tenant_id: "tenant-a",
  namespace_id: "events",
  route_key: "route-x",
  severity: "info",
  message: "hello",
  timestamp: "2026-10-03T00:00:00.000Z",
  hash: "hash-1",
};

test("vNext index settings use generic tenant namespace route dimensions", async () => {
  const client = new FakeClient();
  const writer = new VNextMeiliEventIndexWriter(client, "vnext-events");
  await writer.init();
  assert.deepEqual(client.created, ["vnext-events"]);
  assert.deepEqual(client.idx.filterable, [
    "tenant_id",
    "namespace_id",
    "route_key",
    "severity",
    "timestamp",
  ]);
  assert.deepEqual(client.idx.sortable, ["timestamp"]);
});

test("vNext index writer persists only generic document fields", async () => {
  const client = new FakeClient();
  const writer = new VNextMeiliEventIndexWriter(client, "vnext-events");
  await writer.add(document);
  assert.deepEqual(client.idx.added, [[document]]);
  assert.equal("project_id" in client.idx.added[0][0], false);
  assert.equal("telegram_message_id" in client.idx.added[0][0], false);
  assert.equal("chat_id" in client.idx.added[0][0], false);
  assert.equal("message_id" in client.idx.added[0][0], false);
});

test("existing index is tolerated but unrelated initialization errors fail closed", async () => {
  const existing = new FakeClient();
  existing.createError = { code: "index_already_exists" };
  await new VNextMeiliEventIndexWriter(existing, "vnext-events").init();

  const unavailable = new FakeClient();
  unavailable.createError = new Error("MEILI_UNAVAILABLE");
  await assert.rejects(
    () => new VNextMeiliEventIndexWriter(unavailable, "vnext-events").init(),
    /MEILI_UNAVAILABLE/,
  );
});
