import test from "node:test";
import assert from "node:assert/strict";
import {
  migrationChecksum,
  PostgresVNextMigrationRunner,
  SqlSession,
  SqlSessionFactory,
  VNextMigrationError,
  validateMigrationPlan,
} from "./vnext-migration-runner";

class FakeSession implements SqlSession {
  readonly history: string[] = [];
  released = false;
  constructor(
    private readonly existing: Array<{ migration_id: string; checksum_sha256: string }> = [],
    private readonly failSql?: string,
  ) {}

  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<{ rows: T[]; rowCount?: number | null }> {
    const compact = text.trim().replace(/\s+/g, " ");
    this.history.push(params.length ? `${compact} :: ${JSON.stringify(params)}` : compact);
    if (this.failSql && compact === this.failSql.trim().replace(/\s+/g, " ")) {
      throw new Error("forced migration failure");
    }
    if (compact.startsWith("SELECT migration_id, checksum_sha256")) {
      return { rows: this.existing.map((row) => ({ ...row })) as unknown as T[] };
    }
    return { rows: [] };
  }

  release(): void {
    this.released = true;
  }
}

class FakeFactory implements SqlSessionFactory {
  constructor(readonly session: FakeSession) {}
  async connect(): Promise<SqlSession> {
    return this.session;
  }
}

const migrations = [
  { id: "0001_first", sql: "CREATE TABLE one(id integer);" },
  { id: "0002_second", sql: "CREATE TABLE two(id integer);" },
];

test("migration plan requires unique strictly ordered canonical ids", () => {
  assert.deepEqual(validateMigrationPlan(migrations).map((item) => item.id), ["0001_first", "0002_second"]);
  assert.throws(
    () => validateMigrationPlan([migrations[1], migrations[0]]),
    (error: unknown) => error instanceof VNextMigrationError && error.code === "MIGRATION_ORDER_INVALID",
  );
  assert.throws(
    () => validateMigrationPlan([migrations[0], migrations[0]]),
    (error: unknown) => error instanceof VNextMigrationError && error.code === "MIGRATION_ID_DUPLICATE",
  );
  assert.throws(
    () => validateMigrationPlan([{ id: "first", sql: "SELECT 1" }]),
    (error: unknown) => error instanceof VNextMigrationError && error.code === "MIGRATION_ID_INVALID",
  );
});

test("migration runner applies pending migrations in one locked transaction", async () => {
  const session = new FakeSession();
  const result = await new PostgresVNextMigrationRunner(new FakeFactory(session)).run(migrations);

  assert.deepEqual(result, { applied: ["0001_first", "0002_second"], skipped: [] });
  assert.equal(session.history[0], "BEGIN");
  assert.ok(session.history.some((entry) => entry.startsWith("CREATE TABLE IF NOT EXISTS tgs_schema_migrations")));
  assert.ok(session.history.some((entry) => entry.startsWith("SELECT pg_advisory_xact_lock")));
  assert.ok(session.history.includes("CREATE TABLE one(id integer);"));
  assert.ok(session.history.includes("CREATE TABLE two(id integer);"));
  assert.equal(session.history.at(-1), "COMMIT");
  assert.equal(session.released, true);
});

test("matching applied checksums are skipped idempotently", async () => {
  const session = new FakeSession(migrations.map((migration) => ({
    migration_id: migration.id,
    checksum_sha256: migrationChecksum(migration.sql),
  })));
  const result = await new PostgresVNextMigrationRunner(new FakeFactory(session)).run(migrations);

  assert.deepEqual(result, { applied: [], skipped: ["0001_first", "0002_second"] });
  assert.equal(session.history.includes("CREATE TABLE one(id integer);"), false);
  assert.equal(session.history.includes("CREATE TABLE two(id integer);"), false);
  assert.equal(session.history.at(-1), "COMMIT");
  assert.equal(session.released, true);
});

test("checksum drift fails closed and rolls back", async () => {
  const session = new FakeSession([{ migration_id: "0001_first", checksum_sha256: "a".repeat(64) }]);
  await assert.rejects(
    () => new PostgresVNextMigrationRunner(new FakeFactory(session)).run(migrations),
    (error: unknown) => error instanceof VNextMigrationError && error.code === "MIGRATION_CHECKSUM_MISMATCH",
  );
  assert.equal(session.history.at(-1), "ROLLBACK");
  assert.equal(session.released, true);
});

test("database-ahead state is rejected before applying source migrations", async () => {
  const session = new FakeSession([{ migration_id: "9999_unknown", checksum_sha256: "b".repeat(64) }]);
  await assert.rejects(
    () => new PostgresVNextMigrationRunner(new FakeFactory(session)).run(migrations),
    (error: unknown) => error instanceof VNextMigrationError && error.code === "MIGRATION_DATABASE_AHEAD",
  );
  assert.equal(session.history.includes("CREATE TABLE one(id integer);"), false);
  assert.equal(session.history.at(-1), "ROLLBACK");
  assert.equal(session.released, true);
});

test("migration execution failure rolls back the same session", async () => {
  const session = new FakeSession([], migrations[1].sql);
  await assert.rejects(
    () => new PostgresVNextMigrationRunner(new FakeFactory(session)).run(migrations),
    /forced migration failure/,
  );
  assert.ok(session.history.includes("CREATE TABLE one(id integer);"));
  assert.ok(session.history.includes("CREATE TABLE two(id integer);"));
  assert.equal(session.history.at(-1), "ROLLBACK");
  assert.equal(session.released, true);
});
