import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { PostgresObjectReplicaRepairQueue } from "./postgres-object-replica-repair-queue";

const execFileAsync = promisify(execFile);
const DATABASE_URL = process.env.TGS_POSTGRES_INTEGRATION_URL;
const REQUIRE_INTEGRATION = process.env.TGS_REQUIRE_POSTGRES_INTEGRATION === "1";
if (REQUIRE_INTEGRATION && !DATABASE_URL) throw new Error("TGS_POSTGRES_INTEGRATION_URL_REQUIRED");

function literal(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  throw new Error(`TEST_SQL_PARAM_UNSUPPORTED:${typeof value}`);
}

function bind(text: string, params: readonly unknown[]): string {
  return text.replace(/\$(\d+)/g, (_match, raw: string) => literal(params[Number(raw) - 1]));
}

function csvLine(line: string): string[] {
  const values: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') { current += '"'; i++; }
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
  const headers = csvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const fields = csvLine(line);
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
    const rows = parseCsv(await psql(bind(text, params))) as T[];
    return { rows, rowCount: rows.length };
  }
}

async function reset(): Promise<void> {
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
  await psql(`
    INSERT INTO tgs_tenants (tenant_id, state) VALUES ('tenant-a', 'ACTIVE');
    INSERT INTO tgs_namespaces (tenant_id, namespace_id, state) VALUES ('tenant-a', 'objects', 'ACTIVE');
    INSERT INTO tgs_objects (object_id, tenant_id, namespace_id, object_key, state, current_version)
      VALUES ('11111111-1111-4111-8111-111111111111', 'tenant-a', 'objects', 'empty.bin', 'ACTIVE', 1);
    INSERT INTO tgs_object_versions (
      object_id, version, state, logical_bytes, sha256, encryption_profile, layout, chunk_count, committed_at
    ) VALUES (
      '11111111-1111-4111-8111-111111111111', 1, 'COMMITTED', 0,
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      'none', 'direct', 0, now()
    );
    INSERT INTO tgs_object_replicas (
      replica_id, object_id, version, replica_index, state, target_class, last_error_code, updated_at
    ) VALUES (
      '22222222-2222-4222-8222-222222222222',
      '11111111-1111-4111-8111-111111111111', 1, 1, 'DEGRADED', 'REPLICA', 'READ_FAILED', now() - interval '10 minutes'
    );
  `);
}

test("real PostgreSQL repair queue claims once, separates stale claims, and fences ambiguous retries", {
  skip: !DATABASE_URL,
}, async () => {
  await reset();
  const queue = new PostgresObjectReplicaRepairQueue(new PsqlExecutor());
  const cutoff = new Date(Date.now() + 60_000).toISOString();
  const candidates = await queue.listCandidates({ limit: 10, updatedBefore: cutoff });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].replicaId, "22222222-2222-4222-8222-222222222222");

  const claimed = await queue.claim(candidates[0].replicaId);
  assert.ok(claimed);
  assert.equal(await queue.claim(candidates[0].replicaId), null);

  await queue.markRetryable(candidates[0].replicaId, "TARGET_NOT_COMMITTED");
  const claimedAgain = await queue.claim(candidates[0].replicaId);
  assert.ok(claimedAgain);
  await queue.quarantine(candidates[0].replicaId, "PROVIDER_OUTCOME_AMBIGUOUS");

  const state = parseCsv(await psql(`
    SELECT state, last_error_code FROM tgs_object_replicas
    WHERE replica_id = '22222222-2222-4222-8222-222222222222'
  `));
  assert.deepEqual(state, [{ state: "QUARANTINED", last_error_code: "PROVIDER_OUTCOME_AMBIGUOUS" }]);
  assert.deepEqual(await queue.listCandidates({ limit: 10, updatedBefore: cutoff }), []);

  await psql(`
    UPDATE tgs_object_replicas
    SET state = 'REPAIRING', updated_at = now() - interval '10 minutes'
    WHERE replica_id = '22222222-2222-4222-8222-222222222222'
  `);
  const stale = await queue.listStaleClaims({ limit: 10, updatedBefore: cutoff });
  assert.equal(stale.length, 1);
  assert.equal(stale[0].replicaId, candidates[0].replicaId);
  assert.deepEqual(await queue.listCandidates({ limit: 10, updatedBefore: cutoff }), []);
});
