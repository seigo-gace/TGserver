import { PostgresPoolAdapter, PgPoolLike } from "../control/postgres-pool-adapter";
import { loadVNextMigrations } from "../control/vnext-migration-source";
import { PostgresVNextMigrationRunner, VNextMigrationRunResult, migrationChecksum } from "../control/vnext-migration-runner";

export type VNextPostgresRuntimeConfig = {
  connectionString: string;
  max: number;
  connectionTimeoutMillis: number;
  idleTimeoutMillis: number;
  applicationName: string;
};

export type VNextPostgresReadiness =
  | { ready: true }
  | { ready: false; code: "VNEXT_POSTGRES_NOT_READY" };

export class VNextPostgresRuntimeError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextPostgresRuntimeError";
  }
}

export type NodePgPoolOptions = {
  connectionString: string;
  max: number;
  connectionTimeoutMillis: number;
  idleTimeoutMillis: number;
  application_name: string;
};

export type NodePgModuleLike = {
  Pool: new (options: NodePgPoolOptions) => PgPoolLike;
};

export type NodePgModuleLoader = () => unknown;

function required(value: string | undefined, code: string): string {
  const normalized = value?.trim() ?? "";
  if (!normalized) throw new VNextPostgresRuntimeError(code);
  return normalized;
}

function positiveInt(value: string | undefined, code: string): number {
  const normalized = required(value, code);
  if (!/^\d+$/.test(normalized)) throw new VNextPostgresRuntimeError(code);
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new VNextPostgresRuntimeError(code);
  return parsed;
}

export function readVNextPostgresRuntimeConfig(
  env: Readonly<Record<string, string | undefined>>,
): VNextPostgresRuntimeConfig {
  return {
    connectionString: required(env.TGS_VNEXT_POSTGRES_URL, "VNEXT_POSTGRES_URL_REQUIRED"),
    max: positiveInt(env.TGS_VNEXT_POSTGRES_POOL_MAX, "VNEXT_POSTGRES_POOL_MAX_INVALID"),
    connectionTimeoutMillis: positiveInt(
      env.TGS_VNEXT_POSTGRES_CONNECT_TIMEOUT_MS,
      "VNEXT_POSTGRES_CONNECT_TIMEOUT_INVALID",
    ),
    idleTimeoutMillis: positiveInt(
      env.TGS_VNEXT_POSTGRES_IDLE_TIMEOUT_MS,
      "VNEXT_POSTGRES_IDLE_TIMEOUT_INVALID",
    ),
    applicationName: required(
      env.TGS_VNEXT_POSTGRES_APPLICATION_NAME,
      "VNEXT_POSTGRES_APPLICATION_NAME_REQUIRED",
    ),
  };
}

function defaultPgLoader(): unknown {
  // Deliberately loaded only when an enabled vNext component factory asks for
  // PostgreSQL. Disabled runtime must not import/connect to production storage.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("pg");
}

function pgModule(value: unknown): NodePgModuleLike {
  if (!value || typeof value !== "object") {
    throw new VNextPostgresRuntimeError("VNEXT_PG_PACKAGE_INVALID");
  }
  const pool = (value as { Pool?: unknown }).Pool;
  if (typeof pool !== "function") {
    throw new VNextPostgresRuntimeError("VNEXT_PG_PACKAGE_INVALID");
  }
  return value as NodePgModuleLike;
}

export function createNodePgPoolAdapter(
  config: VNextPostgresRuntimeConfig,
  loader: NodePgModuleLoader = defaultPgLoader,
): PostgresPoolAdapter {
  let loaded: unknown;
  try {
    loaded = loader();
  } catch {
    throw new VNextPostgresRuntimeError("VNEXT_PG_PACKAGE_UNAVAILABLE");
  }
  const module = pgModule(loaded);
  const pool = new module.Pool({
    connectionString: config.connectionString,
    max: config.max,
    connectionTimeoutMillis: config.connectionTimeoutMillis,
    idleTimeoutMillis: config.idleTimeoutMillis,
    application_name: config.applicationName,
  });
  return new PostgresPoolAdapter(pool);
}

/**
 * Explicit PostgreSQL lifecycle for an isolated vNext runtime.
 *
 * Construction creates only the client pool. Schema migration is a separate
 * explicit call so starting a process cannot mutate production schema by
 * accident. The same adapter is shared by migrations and all SQL stores.
 */
export class VNextPostgresRuntime {
  private closed = false;

  constructor(
    readonly sql: PostgresPoolAdapter,
    private readonly migrationsDirectory: string,
  ) {
    if (!migrationsDirectory.trim()) {
      throw new VNextPostgresRuntimeError("VNEXT_MIGRATIONS_DIRECTORY_REQUIRED");
    }
  }

  async readiness(): Promise<VNextPostgresReadiness> {
    if (this.closed) return { ready: false, code: "VNEXT_POSTGRES_NOT_READY" };
    try {
      // Connectivity alone is not readiness. Verify the exact migration ledger
      // read-only; startup must never apply schema changes implicitly.
      const migrations = await loadVNextMigrations(this.migrationsDirectory);
      const applied = await this.sql.query<Record<string, unknown>>(
        "SELECT migration_id, checksum_sha256 FROM tgs_schema_migrations ORDER BY migration_id ASC",
      );
      if (applied.rows.length !== migrations.length || migrations.some((migration, index) =>
        applied.rows[index]?.migration_id !== migration.id
        || applied.rows[index]?.checksum_sha256 !== migrationChecksum(migration.sql)
      )) return { ready: false, code: "VNEXT_POSTGRES_NOT_READY" };
      return { ready: true };
    } catch {
      return { ready: false, code: "VNEXT_POSTGRES_NOT_READY" };
    }
  }

  async migrate(): Promise<VNextMigrationRunResult> {
    if (this.closed) throw new VNextPostgresRuntimeError("VNEXT_POSTGRES_RUNTIME_CLOSED");
    const migrations = await loadVNextMigrations(this.migrationsDirectory);
    return new PostgresVNextMigrationRunner(this.sql).run(migrations);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.sql.close();
  }
}

export function createVNextPostgresRuntime(
  input: {
    env: Readonly<Record<string, string | undefined>>;
    migrationsDirectory: string;
    loader?: NodePgModuleLoader;
  },
): VNextPostgresRuntime {
  const config = readVNextPostgresRuntimeConfig(input.env);
  return new VNextPostgresRuntime(
    createNodePgPoolAdapter(config, input.loader),
    input.migrationsDirectory,
  );
}
