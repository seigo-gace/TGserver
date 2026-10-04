import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { PostgresTenantControlRegistry } from "../registry/tenant-control-registry";
import {
  PostgresVNextObjectReplicaStore,
  VNextObjectReplicaConflictError,
} from "./postgres-object-replica-store";
import { PostgresVNextObjectStore } from "./postgres-object-store";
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
    DROP TABLE IF EXISTS tgs_object_replica_chunks CASCADE;
    DROP TABLE IF EXISTS tgs_object_replicas CASCADE;
    DROP TABLE IF EXISTS tgs_object_chunks CASCADE;
    DROP TABLE IF EXISTS tgs_object_versions CASCADE;
    DROP TABLE IF EXISTS tgs_objects CASCADE;
    DROP TABLE IF EXISTS tgs_entitlements CASCADE;
    DROP TABLE IF EXISTS tgs_namespaces CASCADE;
    DROP TABLE IF EXISTS tgs_tenants CASCADE;
  `);
  const migration7 = await readFile(resolve(process.cwd(), "migrations/0007_vnext_tenant_control.sql"), "utf8");
  const migration9 = await readFile(resolve(process.cwd(), "migrations/0009_vnext_object_store.sql"), "utf8");
  const migration11 = await readFile(resolve(process.cwd(), "migrations/0011_vnext_object_replicas.sql"), "utf8");
  await psql(`${migration7}\n${migration9}\n${migration11}`);
}

const objectId = "11111111-1111-4111-8111-111111111111";
const replicaId = "22222222-2222-4222-8222-222222222222";
const primarySha = "a".repeat(64);
const chunkSha = "b".repeat(64);

function primaryManifest(): VNextObjectManifest {
  return {
    schema: "tgs.object.manifest.v2",
    objectId,
    version: 1,
    logicalBytes: 7,
    sha256: primarySha,
    encryption: { profile: "none" },
    layout: "direct",
    chunks: [{
      index: 1,
      bytes: 7,
      sha256: chunkSha,
      locator: {
        providerId: "hosted-primary",
        botSlotId: "bot-a",
        chatId: "-1001",
        messageThreadId: 77,
        messageId: 901,
        fileId: "primary-file",
      },
    }],
  };
}

function replicaChunk(messageId = 1901) {
  return {
    index: 1,
    bytes: 7,
    sha256: chunkSha,
    locator: {
      providerId: "hosted-replica",
      botSlotId: "bot-b",
      chatId: "-1002",
      messageThreadId: 88,
      messageId,
      fileId: `replica-file-${messageId}`,
    },
  };
}

async function seedCommittedObject(sql: PsqlExecutor): Promise<void> {
  const tenants = new PostgresTenantControlRegistry(sql);
  await tenants.registerTenant("tenant-a");
  await tenants.activateTenant("tenant-a");
  await tenants.registerNamespace({ tenantId: "tenant-a", namespaceId: "objects" });
  await tenants.activateNamespace({ tenantId: "tenant-a", namespaceId: "objects" });
  const objects = new PostgresVNextObjectStore(sql);
  await objects.registerObject({ tenantId: "tenant-a", namespaceId: "objects", objectKey: "key-a", objectId });
  await objects.stageVersion({ tenantId: "tenant-a", namespaceId: "objects", manifest: primaryManifest() });
  await objects.commitVersion({ tenantId: "tenant-a", namespaceId: "objects", objectId, version: 1 });
}

const skip = !DATABASE_URL;

test("real PostgreSQL verifies an independent replica against committed canonical chunk integrity", { skip }, async () => {
  await resetDatabase();
  const sql = new PsqlExecutor();
  await seedCommittedObject(sql);
  const replicas = new PostgresVNextObjectReplicaStore(sql);
  const registered = await replicas.registerReplica({
    replicaId,
    objectId,
    version: 1,
    replicaIndex: 1,
    targetClass: "REPLICA",
  });
  assert.equal(registered.state, "STAGING");
  assert.equal(await replicas.stageChunks(replicaId, [replicaChunk()]), 1);
  const healthy = await replicas.markHealthy(replicaId);
  assert.equal(healthy.state, "HEALTHY");
  assert.ok(healthy.verifiedAt);
  assert.equal((await replicas.listHealthy({ objectId, version: 1 })).length, 1);

  const degraded = await replicas.markDegraded(replicaId, "PROVIDER_UNAVAILABLE");
  assert.equal(degraded.state, "DEGRADED");
  const repairing = await replicas.beginRepair(replicaId);
  assert.equal(repairing.state, "REPAIRING");
  assert.equal(await replicas.stageChunks(replicaId, [replicaChunk(1902)]), 1);
  assert.equal((await replicas.markHealthy(replicaId)).state, "HEALTHY");
});

test("real PostgreSQL refuses to call the canonical primary Telegram message a replica", { skip }, async () => {
  await resetDatabase();
  const sql = new PsqlExecutor();
  await seedCommittedObject(sql);
  const replicas = new PostgresVNextObjectReplicaStore(sql);
  const secondReplicaId = "33333333-3333-4333-8333-333333333333";
  await replicas.registerReplica({
    replicaId: secondReplicaId,
    objectId,
    version: 1,
    replicaIndex: 2,
    targetClass: "REPLICA",
  });
  const primary = primaryManifest().chunks[0];
  await assert.rejects(
    () => replicas.stageChunks(secondReplicaId, [primary]),
    (error: unknown) => error instanceof VNextObjectReplicaConflictError
      && error.code === "REPLICA_CHUNK_SET_INVALID",
  );
});
