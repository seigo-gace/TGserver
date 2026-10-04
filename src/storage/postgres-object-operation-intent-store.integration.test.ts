import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import {
  PostgresOperationLedger,
  SqlExecutor,
  SqlQueryResult,
} from "../control/postgres-operation-ledger";
import { hashOperationRequest } from "../control/operation-ledger";
import { PostgresTenantControlRegistry } from "../registry/tenant-control-registry";
import {
  ObjectOperationIntentConflictError,
  PostgresObjectOperationIntentStore,
} from "./postgres-object-operation-intent-store";
import { PostgresVNextObjectStore } from "./postgres-object-store";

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
    DROP TABLE IF EXISTS tgs_object_operation_intents CASCADE;
    DROP TABLE IF EXISTS tgs_object_chunks CASCADE;
    DROP TABLE IF EXISTS tgs_object_versions CASCADE;
    DROP TABLE IF EXISTS tgs_objects CASCADE;
    DROP TABLE IF EXISTS tgs_api_credentials CASCADE;
    DROP TABLE IF EXISTS tgs_entitlements CASCADE;
    DROP TABLE IF EXISTS tgs_namespaces CASCADE;
    DROP TABLE IF EXISTS tgs_tenants CASCADE;
    DROP TABLE IF EXISTS tgs_operations CASCADE;
  `);
  for (const file of [
    "0001_vnext_operation_ledger.sql",
    "0007_vnext_tenant_control.sql",
    "0009_vnext_object_store.sql",
    "0018_vnext_object_operation_intents.sql",
  ]) {
    await psql(await readFile(resolve(process.cwd(), `migrations/${file}`), "utf8"));
  }
}

const skip = !DATABASE_URL;
const objectId = "11111111-1111-4111-8111-111111111111";
const objectSha = "a".repeat(64);
const chunkSha = "b".repeat(64);

async function setup() {
  await resetDatabase();
  const sql = new PsqlExecutor();
  const tenants = new PostgresTenantControlRegistry(sql);
  await tenants.registerTenant("tenant-a");
  await tenants.activateTenant("tenant-a");
  await tenants.registerNamespace({ tenantId: "tenant-a", namespaceId: "objects" });
  await tenants.activateNamespace({ tenantId: "tenant-a", namespaceId: "objects" });
  const objects = new PostgresVNextObjectStore(sql);
  await objects.registerObject({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectKey: "object-a",
    objectId,
  });
  return {
    sql,
    ledger: new PostgresOperationLedger(sql),
    objects,
    intents: new PostgresObjectOperationIntentStore(sql),
  };
}

test("real PostgreSQL persists immutable PUT intent and rejects a second owner for the same object version", { skip }, async () => {
  const state = await setup();
  const first = await state.ledger.begin({
    kind: "OBJECT_PUT",
    scope: { tenantId: "tenant-a", namespaceId: "objects" },
    idempotencyKey: "put-1",
    requestHash: hashOperationRequest({ objectId, payload: "first" }),
  });
  const intent = await state.intents.reservePut({
    operationId: first.record.operationId,
    objectId,
    version: 1,
    expectedChunks: 1,
    logicalBytes: 3,
    sha256: objectSha,
    encryption: { profile: "none" },
    layout: "direct",
  });
  assert.equal(intent.kind, "OBJECT_PUT");
  assert.equal(intent.expectedChunks, 1);
  assert.equal(intent.logicalBytes, 3);

  const replay = await state.intents.reservePut({
    operationId: first.record.operationId,
    objectId,
    version: 1,
    expectedChunks: 1,
    logicalBytes: 3,
    sha256: objectSha,
    encryption: { profile: "none" },
    layout: "direct",
  });
  assert.equal(replay.operationId, first.record.operationId);

  const second = await state.ledger.begin({
    kind: "OBJECT_PUT",
    scope: { tenantId: "tenant-a", namespaceId: "objects" },
    idempotencyKey: "put-2",
    requestHash: hashOperationRequest({ objectId, payload: "second" }),
  });
  await assert.rejects(
    () => state.intents.reservePut({
      operationId: second.record.operationId,
      objectId,
      version: 1,
      expectedChunks: 1,
      logicalBytes: 3,
      sha256: "c".repeat(64),
      encryption: { profile: "none" },
      layout: "direct",
    }),
    (error: unknown) => error instanceof ObjectOperationIntentConflictError
      && error.code === "OBJECT_INTENT_TARGET_INVALID_OR_OWNED",
  );
});

test("real PostgreSQL persists DELETE target identity including zero-safe expected chunk count", { skip }, async () => {
  const state = await setup();
  await state.objects.stageVersion({
    tenantId: "tenant-a",
    namespaceId: "objects",
    manifest: {
      schema: "tgs.object.manifest.v2",
      objectId,
      version: 1,
      logicalBytes: 3,
      sha256: objectSha,
      encryption: { profile: "none" },
      layout: "direct",
      chunks: [{
        index: 1,
        bytes: 3,
        sha256: chunkSha,
        locator: {
          providerId: "hosted",
          botSlotId: "bot-a",
          chatId: "-1001",
          messageThreadId: 77,
          messageId: 501,
          fileId: "file-1",
        },
      }],
    },
  });
  await state.objects.commitVersion({
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectId,
    version: 1,
  });
  const operation = await state.ledger.begin({
    kind: "OBJECT_DELETE",
    scope: { tenantId: "tenant-a", namespaceId: "objects" },
    idempotencyKey: "delete-1",
    requestHash: hashOperationRequest({ objectId }),
  });
  const intent = await state.intents.reserveDelete({
    operationId: operation.record.operationId,
    objectId,
    version: 1,
    expectedChunks: 1,
  });
  assert.deepEqual(
    { kind: intent.kind, objectId: intent.objectId, version: intent.version, expectedChunks: intent.expectedChunks },
    { kind: "OBJECT_DELETE", objectId, version: 1, expectedChunks: 1 },
  );
  const loaded = await state.intents.get(operation.record.operationId);
  assert.equal(loaded?.kind, "OBJECT_DELETE");
  assert.equal(loaded?.objectId, objectId);
});
