import { readdir, readFile } from "fs/promises";
import { join } from "path";
import {
  PostgresVNextMigrationRunner,
  SqlSessionFactory,
  validateMigrationPlan,
  VNextMigration,
  VNextMigrationRunResult,
} from "./vnext-migration-runner";

export class VNextMigrationSourceError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextMigrationSourceError";
  }
}

function requiredDirectory(value: string): string {
  const normalized = value.trim();
  if (!normalized) throw new VNextMigrationSourceError("MIGRATION_DIRECTORY_REQUIRED");
  return normalized;
}

/**
 * Loads the repository migration set from one confirmed directory.
 *
 * Only regular `NNNN_name.sql` files are accepted. SQL-looking symlinks,
 * directories, or malformed filenames fail closed so production migration order
 * cannot silently depend on filesystem quirks.
 */
export async function loadVNextMigrations(directoryInput: string): Promise<VNextMigration[]> {
  const directory = requiredDirectory(directoryInput);
  const entries = await readdir(directory, { withFileTypes: true });
  const sqlEntries = entries
    .filter((entry) => entry.name.endsWith(".sql"))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (sqlEntries.length === 0) {
    throw new VNextMigrationSourceError("MIGRATION_SOURCE_EMPTY");
  }

  const migrations: VNextMigration[] = [];
  for (const entry of sqlEntries) {
    if (!entry.isFile()) {
      throw new VNextMigrationSourceError("MIGRATION_SOURCE_ENTRY_NOT_REGULAR_FILE");
    }
    const match = /^(\d{4}_[a-z0-9][a-z0-9_]*)\.sql$/.exec(entry.name);
    if (!match) throw new VNextMigrationSourceError("MIGRATION_SOURCE_FILENAME_INVALID");
    const sql = await readFile(join(directory, entry.name), "utf8");
    migrations.push({ id: match[1], sql });
  }

  return validateMigrationPlan(migrations);
}

export async function runVNextMigrationsFromDirectory(
  sessions: SqlSessionFactory,
  directory: string,
): Promise<VNextMigrationRunResult> {
  const migrations = await loadVNextMigrations(directory);
  return new PostgresVNextMigrationRunner(sessions).run(migrations);
}
