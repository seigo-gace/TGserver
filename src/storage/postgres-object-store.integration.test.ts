import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { PostgresTenantControlRegistry } from "../registry/tenant-control-registry";
import { PostgresVNextObjectStore, VNextObjectStoreConflictError } from "./postgres-object-store";
import { VNextObjectManifest } from "./vnext-object-manifest";

const execFileAsync = promisify(execFile);
const DATABASE_URL = process.env.TGS_POSTGRES_INTEGRATION_URL;
const REQUIRE_INTEGRATION = process.env.TGS_REQUIRE_POSTGRES_INTEGRATION === "1";
if (REQUIRE_INTEGRATION && !DATABASE_URL) throw new Error("TGS_POSTGRES_INTEGRATION_URL_REQUIRED");

function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  throw new Error(`TEST_SQL_PARAM_UNSUPPORTED:${typeof value}`);
}

function bindSql(text: string, params: readonly unknown[]): string {
  return text.replace(/\$(\d+)/g, (_match, rawIndex: string) => {
    const index = Number(rawIndex) - 1;
    if (!Number.isSafeInteger(index) || index < 0 || index >= params.length) {
      throw new Error(`TEST_SQL_PARAM_MISSING:${rawIndex}`);
    }
    return sqlLiteral(params[index]);
  });
}

function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') { current += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else current += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { values.push(current); current = ""; }
    else current += char;
  }
  values.push(current);
  return values;
}

function parseCsv(text: string): Array<Record<string, unknown>> {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const lines = normalized.split("\n").filter(Boolean);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const fields = parseCsvLine(line);
    if (fields.length !== headers.length) throw new Error("TEST_PSQL_CSV_COLUMN_MISMATCH");
    return Object.fromEntries(headers.map((header, index) => [header, fields[index] === "" ? null : fields[index]]));
  });
}

async function psql(command: string): Promise<string> {
  if (!DATABASE_URL) throw new Error("TGS_POSTGRES_INTEGRATION_URL_REQUIRED");
  const result = await execFileAsync(
    "psql",
    ["-X", "-q", "--csv", "-v", "ON_ERROR_STOP=1", "-d", DATABASE_URL, "-c", command],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  return String(result.stdout ?? "");
}

class PsqlExecutor implements SqlExecutor {
  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    const rows = parseCsv(await psql(bindSql(text, params))) as T[];
    return { rows, rowCount: rows.length };
  }
}

async function resetDatabase(): Promise<void> {
  await psql(`
    DROP TABLE IF EXISTS tgs_object_chunks CASCADE;
    DROP TABLE IF EXISTS tgs_object_versions CASCADE;
    DROP TABLE IF EXISTS tgs_objects CASCADE;
    DROP TABLE IF EXISTS tgs_api_credentials CASCADE;
    DROP TABLE IF EXISTS tgs_entitlements CASCADE;
    DROP TABLE IF EXISTS tgs_namespaces CASCADE;
    DROP TABLE IF EXISTS tgs_tenants CASCADE;
  `);
  const migration7 = await readFile(resolve(process.cwd(), "migrations/0007_vnext_tenant_control.sql"), "utf8");
  const migration9 = await readFile(resolve(process.cwd(), "migrations/0009_vnext_object_store.sql"), "utf8");
  await psql(`${migration7}\n${migration9}`);
}

const objectId = "11111111-1111-4111-8111-111111111111";
const sha1 = "a".repeat(64);
const sha2 = "b".repeat(64);
const chunk1 = "c".repeat(64);
const chunk2 = "d".repeat(64);
const chunk3 = "e".repeat(64);

function directManifest(): VNextObjectManifest {
  return {
    schema: "tgs.object.manifest.v2",
    objectId,
    version: 1,
    logicalBytes: 7,
    sha256: sha1,
    encryption: { profile: "none" },
    layout: "direct",
    chunks: [{
      index: 1,
      bytes: 7,
      sha256: chunk1,
      locator: {
        providerId: "hosted",
        botSlotId: "bot-a",
        chatId: "-1001",
        messageThreadId: 77,
        messageId: 901,
        fileId: "file-1",
      },
    }],
  };
}

function chunkedManifest(): VNextObjectManifest {
  return {
    schema: "tgs.object.manifest.v2",
    objectId,
    version: 2,
    logicalBytes: 10,
    sha256: sha2,
    encryption: { profile: "none" },
    layout: "chunked",
    chunks: [
      {
        index: 1,
        bytes: 4,
        sha256: chunk2,
        locator: { providerId: "hosted", botSlotId: "bot-a", chatId: "-1001", messageThreadId: 77, messageId: 902, fileId: "file-2" },
      },
      {
        index: 2,
        bytes: 6,
        sha256: chunk3,
        locator: { providerId: "hosted", botSlotId: "bot-b", chatId: "-1001", messageThreadId: 77, messageId: 903, fileId: "file-3" },
      },
    ],
  };
}

const skip = !DATABASE_URL;

test("real PostgreSQL makes staged object metadata visible only after atomic commit and advances versions", { skip }, async () => {
  await resetDatabase();
  const sql = new PsqlExecutor();
  const tenants = new PostgresTenantControlRegistry(sql);
  await tenants.registerTenant("tenant-a");
  await tenants.activateTenant("tenant-a");
  await tenants.registerNamespace({ tenantId: "tenant-a", namespaceId: "objects" });
  await tenants.activateNamespace({ tenantId: "tenant-a", namespaceId: "objects" });

  const store = new PostgresVNextObjectStore(sql);
  const object = await store.registerObject({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectKey: "object-key-a",
    objectId,
  });
  assert.equal(object.state, "STAGING");
  assert.equal(object.currentVersion, 0);

  await store.stageVersion({ tenantId: "tenant-a", namespaceId: "objects", manifest: directManifest() });
  assert.equal(await store.getCurrentManifest({ tenantId: "tenant-a", namespaceId: "objects", objectId }), null);

  const committed1 = await store.commitVersion({ tenantId: "tenant-a", namespaceId: "objects", objectId, version: 1 });
  assert.equal(committed1.state, "ACTIVE");
  assert.equal(committed1.currentVersion, 1);
  const current1 = await store.getCurrentManifest({ tenantId: "tenant-a", namespaceId: "objects", objectId });
  assert.equal(current1?.version, 1);
  assert.equal(current1?.chunks[0].locator.messageId, 901);

  const replay = await store.stageVersion({ tenantId: "tenant-a", namespaceId: "objects", manifest: directManifest() });
  assert.equal(replay.version, 1);

  await store.stageVersion({ tenantId: "tenant-a", namespaceId: "objects", manifest: chunkedManifest() });
  const committed2 = await store.commitVersion({ tenantId: "tenant-a", namespaceId: "objects", objectId, version: 2 });
  assert.equal(committed2.currentVersion, 2);
  const current2 = await store.getCurrentManifest({ tenantId: "tenant-a", namespaceId: "objects", objectId });
  assert.equal(current2?.layout, "chunked");
  assert.equal(current2?.chunks.length, 2);
  assert.equal(current2?.chunks[1].locator.botSlotId, "bot-b");
});

test("real PostgreSQL rejects replay whose manifest differs from durable version", { skip }, async () => {
  await resetDatabase();
  const sql = new PsqlExecutor();
  const tenants = new PostgresTenantControlRegistry(sql);
  await tenants.registerTenant("tenant-a");
  await tenants.activateTenant("tenant-a");
  await tenants.registerNamespace({ tenantId: "tenant-a", namespaceId: "objects" });
  await tenants.activateNamespace({ tenantId: "tenant-a", namespaceId: "objects" });
  const store = new PostgresVNextObjectStore(sql);
  await store.registerObject({ tenantId: "tenant-a", namespaceId: "objects", objectKey: "key", objectId });
  await store.stageVersion({ tenantId: "tenant-a", namespaceId: "objects", manifest: directManifest() });

  const mismatched = directManifest();
  mismatched.sha256 = "f".repeat(64);
  await assert.rejects(
    () => store.stageVersion({ tenantId: "tenant-a", namespaceId: "objects", manifest: mismatched }),
    (error: unknown) => error instanceof VNextObjectStoreConflictError
      && error.code === "OBJECT_VERSION_REPLAY_MISMATCH",
  );
});
