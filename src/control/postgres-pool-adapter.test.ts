import test from "node:test";
import assert from "node:assert/strict";
import {
  PgClientLike,
  PgPoolLike,
  PostgresPoolAdapter,
} from "./postgres-pool-adapter";

class FakeClient implements PgClientLike {
  readonly calls: Array<{ text: string; params: unknown[] }> = [];
  releases = 0;

  async query(text: string, params: unknown[] = []) {
    this.calls.push({ text, params });
    return { rows: [{ source: "client" }], rowCount: 1 };
  }

  release(): void {
    this.releases++;
  }
}

class FakePool implements PgPoolLike {
  readonly calls: Array<{ text: string; params: unknown[] }> = [];
  readonly client = new FakeClient();
  connects = 0;
  ends = 0;

  async query(text: string, params: unknown[] = []) {
    this.calls.push({ text, params });
    return { rows: [{ source: "pool" }], rowCount: 1 };
  }

  async connect(): Promise<PgClientLike> {
    this.connects++;
    return this.client;
  }

  async end(): Promise<void> {
    this.ends++;
  }
}

test("pool adapter satisfies generic SqlExecutor without leaking mutable params", async () => {
  const pool = new FakePool();
  const adapter = new PostgresPoolAdapter(pool);
  const params = ["tenant-a"] as const;
  const result = await adapter.query<{ source: string }>("SELECT $1", params);
  assert.deepEqual(result, { rows: [{ source: "pool" }], rowCount: 1 });
  assert.deepEqual(pool.calls, [{ text: "SELECT $1", params: ["tenant-a"] }]);
  assert.notEqual(pool.calls[0].params, params);
});

test("migration session pins one client and releases it exactly once", async () => {
  const pool = new FakePool();
  const adapter = new PostgresPoolAdapter(pool);
  const session = await adapter.connect();
  await session.query<{ source: string }>("BEGIN");
  await session.query<{ source: string }>("SELECT $1", [7]);
  session.release();
  session.release();

  assert.equal(pool.connects, 1);
  assert.deepEqual(pool.client.calls, [
    { text: "BEGIN", params: [] },
    { text: "SELECT $1", params: [7] },
  ]);
  assert.equal(pool.client.releases, 1);
});

test("pool close delegates to the injected production pool", async () => {
  const pool = new FakePool();
  const adapter = new PostgresPoolAdapter(pool);
  await adapter.close();
  assert.equal(pool.ends, 1);
});
