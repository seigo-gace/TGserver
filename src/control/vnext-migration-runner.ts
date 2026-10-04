import { createHash } from "crypto";
import { SqlExecutor } from "./postgres-operation-ledger";

export type VNextMigration = {
  id: string;
  sql: string;
};

export type VNextMigrationRunResult = {
  applied: string[];
  skipped: string[];
};

export interface SqlSession extends SqlExecutor {
  release(): void | Promise<void>;
}

export interface SqlSessionFactory {
  connect(): Promise<SqlSession>;
}

export class VNextMigrationError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextMigrationError";
  }
}

type AppliedMigrationRow = Record<string, unknown> & {
  migration_id: unknown;
  checksum_sha256: unknown;
};

function requiredText(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new VNextMigrationError(code);
  return value.trim();
}

function canonicalSql(sql: string): string {
  return sql.replace(/\r\n/g, "\n");
}

export function migrationChecksum(sql: string): string {
  return createHash("sha256").update(canonicalSql(sql), "utf8").digest("hex");
}

export function validateMigrationPlan(migrations: readonly VNextMigration[]): VNextMigration[] {
  const normalized = migrations.map((migration) => ({
    id: requiredText(migration.id, "MIGRATION_ID_REQUIRED"),
    sql: canonicalSql(requiredText(migration.sql, "MIGRATION_SQL_REQUIRED")),
  }));

  const seen = new Set<string>();
  let previous = "";
  for (const migration of normalized) {
    if (!/^\d{4}_[a-z0-9][a-z0-9_]*$/.test(migration.id)) {
      throw new VNextMigrationError("MIGRATION_ID_INVALID");
    }
    if (seen.has(migration.id)) throw new VNextMigrationError("MIGRATION_ID_DUPLICATE");
    if (previous && migration.id <= previous) {
      throw new VNextMigrationError("MIGRATION_ORDER_INVALID");
    }
    seen.add(migration.id);
    previous = migration.id;
  }
  return normalized;
}

/**
 * Transactional vNext schema migration runner.
 *
 * A dedicated SQL session is required because BEGIN/COMMIT and advisory locking
 * must stay on one PostgreSQL connection. The runner never accepts arbitrary
 * table names, never rewrites an applied migration, and fails closed when the
 * database contains an unknown migration or a checksum differs from source.
 */
export class PostgresVNextMigrationRunner {
  constructor(
    private readonly sessions: SqlSessionFactory,
    private readonly lockName = "tgserver-vnext-schema",
  ) {}

  async run(migrationsInput: readonly VNextMigration[]): Promise<VNextMigrationRunResult> {
    const migrations = validateMigrationPlan(migrationsInput);
    const session = await this.sessions.connect();
    let inTransaction = false;
    try {
      await session.query<Record<string, unknown>>("BEGIN");
      inTransaction = true;
      await session.query<Record<string, unknown>>(`
        CREATE TABLE IF NOT EXISTS tgs_schema_migrations (
          migration_id TEXT PRIMARY KEY,
          checksum_sha256 TEXT NOT NULL CHECK (checksum_sha256 ~ '^[a-f0-9]{64}$'),
          applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `);
      await session.query<Record<string, unknown>>(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [requiredText(this.lockName, "MIGRATION_LOCK_NAME_REQUIRED")],
      );

      const appliedResult = await session.query<AppliedMigrationRow>(
        "SELECT migration_id, checksum_sha256 FROM tgs_schema_migrations ORDER BY migration_id ASC",
      );
      const applied = new Map<string, string>();
      for (const row of appliedResult.rows) {
        const id = requiredText(row.migration_id, "MIGRATION_APPLIED_ID_INVALID");
        const checksum = requiredText(row.checksum_sha256, "MIGRATION_APPLIED_CHECKSUM_INVALID");
        if (!/^[a-f0-9]{64}$/.test(checksum)) {
          throw new VNextMigrationError("MIGRATION_APPLIED_CHECKSUM_INVALID");
        }
        applied.set(id, checksum);
      }

      const sourceIds = new Set(migrations.map((migration) => migration.id));
      for (const id of applied.keys()) {
        if (!sourceIds.has(id)) throw new VNextMigrationError("MIGRATION_DATABASE_AHEAD");
      }

      const result: VNextMigrationRunResult = { applied: [], skipped: [] };
      for (const migration of migrations) {
        const checksum = migrationChecksum(migration.sql);
        const existing = applied.get(migration.id);
        if (existing) {
          if (existing !== checksum) throw new VNextMigrationError("MIGRATION_CHECKSUM_MISMATCH");
          result.skipped.push(migration.id);
          continue;
        }

        await session.query<Record<string, unknown>>(migration.sql);
        await session.query<Record<string, unknown>>(
          "INSERT INTO tgs_schema_migrations (migration_id, checksum_sha256) VALUES ($1, $2)",
          [migration.id, checksum],
        );
        result.applied.push(migration.id);
      }

      await session.query<Record<string, unknown>>("COMMIT");
      inTransaction = false;
      return result;
    } catch (error) {
      if (inTransaction) {
        await session.query<Record<string, unknown>>("ROLLBACK").catch(() => undefined);
      }
      throw error;
    } finally {
      await session.release();
    }
  }
}
