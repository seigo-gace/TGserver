import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
  createNodePgPoolAdapter,
  createVNextPostgresRuntime,
  readVNextPostgresRuntimeConfig,
  VNextPostgresRuntimeError,
} from "./vnext-postgres-runtime";
import { PgClientLike, PgPoolLike, PgQueryResultLike } from "../control/postgres-pool-adapter";
import { migrationChecksum } from "../control/vnext-migration-runner";

const env = {
  TGS_VNEXT_POSTGRES_URL: "postgresql://tgs:secret@127.0.0.1:5432/tgs",
  TGS_VNEXT_POSTGRES_POOL_MAX: "7",
  TGS_VNEXT_POSTGRES_CONNECT_TIMEOUT_MS: "2500",
  TGS_VNEXT_POSTGRES_IDLE_TIMEOUT_MS: "30000",
  TGS_VNEXT_POSTGRES_APPLICATION_NAME: "tgserver-vnext-isolated",
};

class FakeClient implements PgClientLike {
  readonly calls: Array<{ text: string; params: unknown[] }> = [];
  released = 0;

  async query(text: string, params: unknown[] = []): Promise<PgQueryResultLike> {
    this.calls.push({ text, params });
    if (/SELECT migration_id/.test(text)) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 0 };
  }

  release(): void {
    this.released++;
  }
}

class FakePool implements PgPoolLike {
  static lastOptions: unknown;
  readonly directCalls: string[] = [];
  readonly client = new FakeClient();
  ended = 0;
  migrationRows: Record<string, unknown>[] = [];

  constructor(options: unknown) {
    FakePool.lastOptions = options;
  }

  async query(text: string): Promise<PgQueryResultLike> {
    this.directCalls.push(text);
    if (text.includes("SELECT migration_id, checksum_sha256")) {
      return { rows: this.migrationRows, rowCount: this.migrationRows.length };
    }
    return { rows: [], rowCount: 0 };
  }

  async connect(): Promise<PgClientLike> {
    return this.client;
  }

  async end(): Promise<void> {
    this.ended++;
  }
}

test("PostgreSQL runtime config is explicit and does not invent pool thresholds", () => {
  assert.deepEqual(readVNextPostgresRuntimeConfig(env), {
    connectionString: env.TGS_VNEXT_POSTGRES_URL,
    max: 7,
    connectionTimeoutMillis: 2500,
    idleTimeoutMillis: 30000,
    applicationName: "tgserver-vnext-isolated",
  });
  assert.throws(
    () => readVNextPostgresRuntimeConfig({ ...env, TGS_VNEXT_POSTGRES_POOL_MAX: undefined }),
    (error: unknown) => error instanceof VNextPostgresRuntimeError
      && error.code === "VNEXT_POSTGRES_POOL_MAX_INVALID",
  );
  assert.throws(
    () => readVNextPostgresRuntimeConfig({ ...env, TGS_VNEXT_POSTGRES_CONNECT_TIMEOUT_MS: "0" }),
    (error: unknown) => error instanceof VNextPostgresRuntimeError
      && error.code === "VNEXT_POSTGRES_CONNECT_TIMEOUT_INVALID",
  );
});

test("node-pg pool adapter uses only explicit config and fails closed when package is missing", async () => {
  const config = readVNextPostgresRuntimeConfig(env);
  const adapter = createNodePgPoolAdapter(config, () => ({ Pool: FakePool }));
  assert.deepEqual(FakePool.lastOptions, {
    connectionString: env.TGS_VNEXT_POSTGRES_URL,
    max: 7,
    connectionTimeoutMillis: 2500,
    idleTimeoutMillis: 30000,
    application_name: "tgserver-vnext-isolated",
  });
  await adapter.query("SELECT 1");
  await adapter.close();

  assert.throws(
    () => createNodePgPoolAdapter(config, () => { throw new Error("module missing"); }),
    (error: unknown) => error instanceof VNextPostgresRuntimeError
      && error.code === "VNEXT_PG_PACKAGE_UNAVAILABLE",
  );
  assert.throws(
    () => createNodePgPoolAdapter(config, () => ({})),
    (error: unknown) => error instanceof VNextPostgresRuntimeError
      && error.code === "VNEXT_PG_PACKAGE_INVALID",
  );
});

test("runtime readiness never auto-migrates and migration remains an explicit dedicated-session action", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tgs-vnext-pg-runtime-"));
  try {
    await writeFile(join(directory, "0001_test.sql"), "CREATE TABLE tgs_test_only(id integer);", "utf8");
    const runtime = createVNextPostgresRuntime({
      env,
      migrationsDirectory: directory,
      loader: () => ({ Pool: FakePool }),
    });
    const pool = (runtime.sql as unknown as { pool?: FakePool }).pool;

    assert.deepEqual(await runtime.readiness(), { ready: false, code: "VNEXT_POSTGRES_NOT_READY" });
    assert.equal(pool?.client.calls.length, 0);
    if (!pool) throw new Error("TEST_POOL_MISSING");
    const correct = { migration_id: "0001_test", checksum_sha256: migrationChecksum("CREATE TABLE tgs_test_only(id integer);") };
    pool.migrationRows = [{ ...correct, checksum_sha256: "0".repeat(64) }];
    assert.deepEqual(await runtime.readiness(), { ready: false, code: "VNEXT_POSTGRES_NOT_READY" });
    pool.migrationRows = [correct, { migration_id: "0002_unknown", checksum_sha256: "0".repeat(64) }];
    assert.deepEqual(await runtime.readiness(), { ready: false, code: "VNEXT_POSTGRES_NOT_READY" });
    pool.migrationRows = [correct];
    assert.deepEqual(await runtime.readiness(), { ready: true });
    assert.equal(pool.client.calls.length, 0);
    assert.equal(pool.directCalls.every(sql => sql.startsWith("SELECT migration_id")), true);
    pool.migrationRows = [];
    const migrated = await runtime.migrate();
    assert.deepEqual(migrated, { applied: ["0001_test"], skipped: [] });

    // The migration runner must use one checked-out client for BEGIN/lock/schema/
    // migration/COMMIT and release it exactly once.
    const fakePool = (runtime.sql as unknown as { pool: FakePool }).pool;
    assert.equal(fakePool.client.calls[0].text, "BEGIN");
    assert.equal(fakePool.client.calls.some((call) => call.text.includes("pg_advisory_xact_lock")), true);
    assert.equal(fakePool.client.calls.some((call) => call.text.includes("CREATE TABLE tgs_test_only")), true);
    assert.equal(fakePool.client.calls.at(-1)?.text, "COMMIT");
    assert.equal(fakePool.client.released, 1);

    await runtime.close();
    assert.equal(fakePool.ended, 1);
    assert.deepEqual(await runtime.readiness(), { ready: false, code: "VNEXT_POSTGRES_NOT_READY" });
    await assert.rejects(
      () => runtime.migrate(),
      (error: unknown) => error instanceof VNextPostgresRuntimeError
        && error.code === "VNEXT_POSTGRES_RUNTIME_CLOSED",
    );
    void pool;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
