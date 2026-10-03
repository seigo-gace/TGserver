import test from "node:test";
import assert from "node:assert/strict";
import { PostgresPoolAdapter, PgClientLike, PgPoolLike, PgQueryResultLike } from "../control/postgres-pool-adapter";
import { VNextRuntimeComponents, VNextRuntimeGate } from "./vnext-runtime";
import {
  VNextPostgresHostResource,
  VNextRuntimeHost,
  VNextRuntimeHostError,
} from "./vnext-runtime-host";

class NoopClient implements PgClientLike {
  async query(): Promise<PgQueryResultLike> { return { rows: [] }; }
  release(): void {}
}

class NoopPool implements PgPoolLike {
  async query(): Promise<PgQueryResultLike> { return { rows: [] }; }
  async connect(): Promise<PgClientLike> { return new NoopClient(); }
  async end(): Promise<void> {}
}

class FakePostgres implements VNextPostgresHostResource {
  readonly sql = new PostgresPoolAdapter(new NoopPool());
  closeCalls = 0;
  migrateCalls = 0;
  readinessCalls = 0;
  ready = true;
  readonly calls: string[];

  constructor(calls: string[]) {
    this.calls = calls;
  }

  async readiness(): Promise<{ ready: true } | { ready: false; code: string }> {
    this.readinessCalls++;
    this.calls.push("postgres.readiness");
    return this.ready ? { ready: true } : { ready: false, code: "POSTGRES_DOWN" };
  }

  async migrate() {
    this.migrateCalls++;
    this.calls.push("postgres.migrate");
    return { applied: ["0001_test"], skipped: [] };
  }

  async close(): Promise<void> {
    this.closeCalls++;
    this.calls.push("postgres.close");
  }
}

function components(calls: string[], sql: PostgresPoolAdapter): VNextRuntimeComponents {
  void sql;
  return {
    ingest: {
      async ingest() {
        return {
          status: "retryable_failure" as const,
          operationId: "op-1",
          hash: "hash-1",
          code: "TEST_ONLY",
        };
      },
    },
    objects: {
      async register() {
        return {
          objectId: "11111111-1111-4111-8111-111111111111",
          state: "STAGING" as const,
          currentVersion: 0,
          duplicate: false,
        };
      },
      async write(input) {
        return {
          status: "committed" as const,
          objectId: input.objectId,
          version: 1,
          logicalBytes: input.bytes.length,
          sha256: "a".repeat(64),
          duplicate: false,
        };
      },
      async read(input) {
        return {
          objectId: input.objectId,
          version: 1,
          logicalBytes: 0,
          sha256: "a".repeat(64),
          bytes: Buffer.alloc(0),
        };
      },
      async remove(input) {
        return { status: "deleted" as const, objectId: input.objectId, duplicate: false };
      },
    },
    reconciliation: {
      start() { calls.push("worker.start"); },
      stop() { calls.push("worker.stop"); },
    },
    async readiness() {
      calls.push("components.readiness");
      return { ready: true as const };
    },
  };
}

function enabledGate(): VNextRuntimeGate {
  return { enabled: true, profile: "isolated" };
}

test("disabled host never constructs PostgreSQL or components", async () => {
  let postgresCalls = 0;
  let componentCalls = 0;
  const host = new VNextRuntimeHost(
    { enabled: false, profile: "disabled" },
    () => { postgresCalls++; return new FakePostgres([]); },
    (sql) => { componentCalls++; return components([], sql); },
  );

  await host.start();
  assert.equal(postgresCalls, 0);
  assert.equal(componentCalls, 0);
  assert.deepEqual(await host.readiness(), { status: "disabled" });
  await host.stop();
  assert.equal(postgresCalls, 0);
});

test("enabled host injects one SQL adapter, checks PostgreSQL readiness first, then stops worker before pool", async () => {
  const calls: string[] = [];
  const postgres = new FakePostgres(calls);
  let receivedSql: PostgresPoolAdapter | undefined;
  const host = new VNextRuntimeHost(
    enabledGate(),
    () => postgres,
    (sql) => {
      receivedSql = sql;
      return components(calls, sql);
    },
  );

  await host.start();
  assert.equal(receivedSql, postgres.sql);
  assert.deepEqual(calls, ["worker.start"]);
  assert.deepEqual(await host.readiness(), { status: "ready" });
  assert.deepEqual(calls, ["worker.start", "postgres.readiness", "components.readiness"]);

  await host.stop();
  assert.deepEqual(calls.slice(-2), ["worker.stop", "postgres.close"]);
  assert.equal(postgres.closeCalls, 1);
  await assert.rejects(
    () => host.start(),
    (error: unknown) => error instanceof VNextRuntimeHostError
      && error.code === "VNEXT_RUNTIME_HOST_STOPPED",
  );
  await assert.rejects(
    () => host.migrate(),
    (error: unknown) => error instanceof VNextRuntimeHostError
      && error.code === "VNEXT_RUNTIME_HOST_STOPPED",
  );
});

test("database not-ready short-circuits component readiness", async () => {
  const calls: string[] = [];
  const postgres = new FakePostgres(calls);
  postgres.ready = false;
  const host = new VNextRuntimeHost(enabledGate(), () => postgres, (sql) => components(calls, sql));
  await host.start();
  assert.deepEqual(await host.readiness(), { status: "not_ready", code: "POSTGRES_DOWN" });
  assert.deepEqual(calls, ["worker.start", "postgres.readiness"]);
  await host.stop();
});

test("component construction failure closes PostgreSQL and leaves host non-restartable", async () => {
  const calls: string[] = [];
  const postgres = new FakePostgres(calls);
  const host = new VNextRuntimeHost(
    enabledGate(),
    () => postgres,
    () => { throw new Error("COMPONENT_FACTORY_FAILED"); },
  );
  await assert.rejects(() => host.start(), /COMPONENT_FACTORY_FAILED/);
  assert.deepEqual(calls, ["postgres.close"]);
  assert.equal(postgres.closeCalls, 1);
  await assert.rejects(
    () => host.start(),
    (error: unknown) => error instanceof VNextRuntimeHostError
      && error.code === "VNEXT_RUNTIME_HOST_STOPPED",
  );
});

test("migration is explicit, does not construct components or start workers, and always closes temporary pool", async () => {
  const calls: string[] = [];
  const postgres = new FakePostgres(calls);
  let componentCalls = 0;
  const host = new VNextRuntimeHost(
    enabledGate(),
    () => postgres,
    (sql) => { componentCalls++; return components(calls, sql); },
  );
  assert.deepEqual(await host.migrate(), { applied: ["0001_test"], skipped: [] });
  assert.equal(componentCalls, 0);
  assert.deepEqual(calls, ["postgres.migrate", "postgres.close"]);
});

test("disabled host refuses migration without constructing PostgreSQL", async () => {
  let postgresCalls = 0;
  const host = new VNextRuntimeHost(
    { enabled: false, profile: "disabled" },
    () => { postgresCalls++; return new FakePostgres([]); },
    (sql) => components([], sql),
  );
  await assert.rejects(
    () => host.migrate(),
    (error: unknown) => error instanceof VNextRuntimeHostError
      && error.code === "VNEXT_RUNTIME_DISABLED",
  );
  assert.equal(postgresCalls, 0);
});
