import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
  loadVNextMigrations,
  VNextMigrationSourceError,
} from "./vnext-migration-source";

async function withTempDir(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "tgs-migrations-"));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("migration source loads regular SQL files in deterministic order", async () => {
  await withTempDir(async (directory) => {
    await writeFile(join(directory, "0002_second.sql"), "SELECT 2;\r\n", "utf8");
    await writeFile(join(directory, "0001_first.sql"), "SELECT 1;\n", "utf8");
    await writeFile(join(directory, "README.md"), "ignored", "utf8");

    const migrations = await loadVNextMigrations(directory);
    assert.deepEqual(migrations.map((migration) => migration.id), ["0001_first", "0002_second"]);
    assert.equal(migrations[0].sql, "SELECT 1;");
    assert.equal(migrations[1].sql, "SELECT 2;");
  });
});

test("migration source rejects malformed SQL filenames", async () => {
  await withTempDir(async (directory) => {
    await writeFile(join(directory, "01_bad.sql"), "SELECT 1;", "utf8");
    await assert.rejects(
      loadVNextMigrations(directory),
      (error: unknown) => error instanceof VNextMigrationSourceError
        && error.code === "MIGRATION_SOURCE_FILENAME_INVALID",
    );
  });
});

test("migration source rejects SQL-looking non-regular entries", async () => {
  await withTempDir(async (directory) => {
    await mkdir(join(directory, "0001_directory.sql"));
    await assert.rejects(
      loadVNextMigrations(directory),
      (error: unknown) => error instanceof VNextMigrationSourceError
        && error.code === "MIGRATION_SOURCE_ENTRY_NOT_REGULAR_FILE",
    );
  });
});

test("migration source fails closed when no migrations are present", async () => {
  await withTempDir(async (directory) => {
    await assert.rejects(
      loadVNextMigrations(directory),
      (error: unknown) => error instanceof VNextMigrationSourceError
        && error.code === "MIGRATION_SOURCE_EMPTY",
    );
  });
});
