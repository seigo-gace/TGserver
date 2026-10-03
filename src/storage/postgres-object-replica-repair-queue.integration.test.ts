import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { PostgresObjectReplicaRepairQueue } from "./postgres-object-replica-repair-queue";
import { PostgresReplicaRepairAttemptJournal } from "./postgres-replica-repair-attempt-journal";
import { PostgresReplicaRepairCanonicalSource } from "./postgres-replica-repair-canonical-source";
import { PostgresReplicaTargetRouteBindingStore, ReplicaTargetRouteBindingError } from "./postgres-replica-target-route-binding-store";

const execFileAsync = promisify(execFile);
const DATABASE_URL = process.env.TGS_POSTGRES_INTEGRATION_URL;
const REQUIRE_INTEGRATION = process.env.TGS_REQUIRE_POSTGRES_INTEGRATION === "1";
if (REQUIRE_INTEGRATION && !DATABASE_URL) throw new Error("TGS_POSTGRES_INTEGRATION_URL_REQUIRED");

const objectId = "11111111-1111-4111-8111-111111111111";
const replicaId = "22222222-2222-4222-8222-222222222222";
const primaryPoolId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const replicaPoolId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const primaryGroupId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const replicaGroupId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const primaryRouteId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const replicaRouteId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const sha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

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

async function resetSchema(): Promise<void> {
  await psql(`
    DROP TABLE IF EXISTS tgs_replica_target_route_bindings CASCADE;
    DROP TABLE IF EXISTS tgs_replica_repair_attempts CASCADE;
    DROP TABLE IF EXISTS tgs_object_replica_chunks CASCADE;
    DROP TABLE IF EXISTS tgs_object_replicas CASCADE;
    DROP TABLE IF EXISTS tgs_object_route_bindings CASCADE;
    DROP TABLE IF EXISTS tgs_object_chunks CASCADE;
    DROP TABLE IF EXISTS tgs_object_versions CASCADE;
    DROP TABLE IF EXISTS tgs_objects CASCADE;
    DROP TABLE IF EXISTS tgs_topic_generations CASCADE;
    DROP TABLE IF EXISTS tgs_routes CASCADE;
    DROP TABLE IF EXISTS tgs_groups CASCADE;
    DROP TABLE IF EXISTS tgs_group_pools CASCADE;
    DROP TABLE IF EXISTS tgs_entitlements CASCADE;
    DROP TABLE IF EXISTS tgs_namespaces CASCADE;
    DROP TABLE IF EXISTS tgs_tenants CASCADE;
    DROP FUNCTION IF EXISTS tgs_bump_replica_repair_generation() CASCADE;
  `);
  const migration3 = await readFile(resolve(process.cwd(), "migrations/0003_vnext_routing_registry.sql"), "utf8");
  const migration7 = await readFile(resolve(process.cwd(), "migrations/0007_vnext_tenant_control.sql"), "utf8");
  const migration9 = await readFile(resolve(process.cwd(), "migrations/0009_vnext_object_store.sql"), "utf8");
  const migration11 = await readFile(resolve(process.cwd(), "migrations/0011_vnext_object_replicas.sql"), "utf8");
  const migration13 = await readFile(resolve(process.cwd(), "migrations/0013_vnext_object_route_bindings.sql"), "utf8");
  const migration15 = await readFile(resolve(process.cwd(), "migrations/0015_vnext_replica_repair_attempts.sql"), "utf8");
  const migration16 = await readFile(resolve(process.cwd(), "migrations/0016_vnext_replica_target_routes.sql"), "utf8");
  await psql(`${migration3}\n${migration7}\n${migration9}\n${migration11}\n${migration13}\n${migration15}\n${migration16}`);
}

async function insertRoutingFixture(): Promise<void> {
  await psql(`
    INSERT INTO tgs_group_pools (pool_id, pool_key, storage_class, state) VALUES
      ('${primaryPoolId}', 'OBJECT-PRIMARY', 'OBJECT_PRIMARY', 'ACTIVE'),
      ('${replicaPoolId}', 'OBJECT-REPLICA', 'REPLICA_RECOVERY', 'ACTIVE');
    INSERT INTO tgs_groups (group_id, pool_id, provider_id, bot_slot_id, telegram_chat_id, shard_key, state) VALUES
      ('${primaryGroupId}', '${primaryPoolId}', 'hosted', 'bot-a', '-1001', 'p-01', 'ACTIVE'),
      ('${replicaGroupId}', '${replicaPoolId}', 'hosted', 'bot-b', '-1002', 'r-01', 'ACTIVE');
    INSERT INTO tgs_routes (route_id, tenant_id, namespace_id, route_key, pool_id, state, active_generation) VALUES
      ('${primaryRouteId}', 'tenant-a', 'objects', 'primary', '${primaryPoolId}', 'ACTIVE', 0),
      ('${replicaRouteId}', 'tenant-a', 'objects', 'replica', '${replicaPoolId}', 'ACTIVE', 0),
      ('99999999-9999-4999-8999-999999999999', 'tenant-a', 'objects', 'same-pool-target', '${primaryPoolId}', 'ACTIVE', 0);
  `);
}

async function resetQueueFixture(): Promise<void> {
  await resetSchema();
  await psql(`
    INSERT INTO tgs_tenants (tenant_id, state) VALUES ('tenant-a', 'ACTIVE');
    INSERT INTO tgs_namespaces (tenant_id, namespace_id, state) VALUES ('tenant-a', 'objects', 'ACTIVE');
    INSERT INTO tgs_objects (object_id, tenant_id, namespace_id, object_key, state, current_version)
      VALUES ('${objectId}', 'tenant-a', 'objects', 'empty.bin', 'ACTIVE', 1);
    INSERT INTO tgs_object_versions (
      object_id, version, state, logical_bytes, sha256, encryption_profile, layout, chunk_count, committed_at
    ) VALUES (
      '${objectId}', 1, 'COMMITTED', 0,
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      'none', 'direct', 0, now()
    );
    INSERT INTO tgs_object_replicas (
      replica_id, object_id, version, replica_index, state, target_class, last_error_code, updated_at
    ) VALUES (
      '${replicaId}', '${objectId}', 1, 1, 'DEGRADED', 'REPLICA', 'READ_FAILED', now() - interval '10 minutes'
    );
  `);
}

async function resetRepairEvidenceFixture(): Promise<void> {
  await resetSchema();
  await insertRoutingFixture();
  await psql(`
    INSERT INTO tgs_tenants (tenant_id, state) VALUES ('tenant-a', 'ACTIVE');
    INSERT INTO tgs_namespaces (tenant_id, namespace_id, state) VALUES ('tenant-a', 'objects', 'ACTIVE');
    INSERT INTO tgs_objects (object_id, tenant_id, namespace_id, object_key, state, current_version)
      VALUES ('${objectId}', 'tenant-a', 'objects', 'repair.bin', 'ACTIVE', 1);
    INSERT INTO tgs_object_route_bindings (object_id, tenant_id, namespace_id, route_key)
      VALUES ('${objectId}', 'tenant-a', 'objects', 'primary');
    INSERT INTO tgs_object_versions (
      object_id, version, state, logical_bytes, sha256, encryption_profile, layout, chunk_count, committed_at
    ) VALUES (
      '${objectId}', 1, 'COMMITTED', 3, '${sha256}', 'none', 'direct', 1, now()
    );
    INSERT INTO tgs_object_chunks (
      object_id, version, chunk_index, bytes, sha256, provider_id, bot_slot_id,
      chat_id, message_thread_id, message_id, telegram_file_id
    ) VALUES (
      '${objectId}', 1, 1, 3, '${sha256}', 'hosted', 'bot-a', '-1001', 11, 20, 'primary-file'
    );
    INSERT INTO tgs_object_replicas (
      replica_id, object_id, version, replica_index, state, target_class, last_error_code, updated_at
    ) VALUES (
      '${replicaId}', '${objectId}', 1, 1, 'REPAIRING', 'REPLICA', 'READ_FAILED', now() - interval '10 minutes'
    );
  `);
}

test("real PostgreSQL repair queue claims once, separates stale claims, and fences ambiguous retries", {
  skip: !DATABASE_URL,
}, async () => {
  await resetQueueFixture();
  const queue = new PostgresObjectReplicaRepairQueue(new PsqlExecutor());
  const cutoff = new Date(Date.now() + 60_000).toISOString();
  const candidates = await queue.listCandidates({ limit: 10, updatedBefore: cutoff });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].replicaId, replicaId);
  assert.equal(candidates[0].repairGeneration, 0);

  const claimed = await queue.claim(candidates[0].replicaId);
  assert.ok(claimed);
  assert.equal(claimed.repairGeneration, 0);
  assert.equal(await queue.claim(candidates[0].replicaId), null);

  await queue.markRetryable(candidates[0].replicaId, "TARGET_NOT_COMMITTED");
  const claimedAgain = await queue.claim(candidates[0].replicaId);
  assert.ok(claimedAgain);
  assert.equal(claimedAgain.repairGeneration, 0);
  await queue.quarantine(candidates[0].replicaId, "PROVIDER_OUTCOME_AMBIGUOUS");

  const state = parseCsv(await psql(`
    SELECT state, last_error_code, repair_generation FROM tgs_object_replicas
    WHERE replica_id = '${replicaId}'
  `));
  assert.deepEqual(state, [{
    state: "QUARANTINED",
    last_error_code: "PROVIDER_OUTCOME_AMBIGUOUS",
    repair_generation: "0",
  }]);
  assert.deepEqual(await queue.listCandidates({ limit: 10, updatedBefore: cutoff }), []);

  await psql(`
    UPDATE tgs_object_replicas
    SET state = 'REPAIRING', updated_at = now() - interval '10 minutes'
    WHERE replica_id = '${replicaId}'
  `);
  const stale = await queue.listStaleClaims({ limit: 10, updatedBefore: cutoff });
  assert.equal(stale.length, 1);
  assert.equal(stale[0].replicaId, candidates[0].replicaId);
  assert.equal(stale[0].repairGeneration, 0);
  assert.deepEqual(await queue.listCandidates({ limit: 10, updatedBefore: cutoff }), []);
});

test("real PostgreSQL target-route binding requires a different pool and resolves only active isolated repair targets", {
  skip: !DATABASE_URL,
}, async () => {
  await resetRepairEvidenceFixture();
  const store = new PostgresReplicaTargetRouteBindingStore(new PsqlExecutor());
  await assert.rejects(
    store.register({
      tenantId: "tenant-a",
      namespaceId: "objects",
      primaryRouteKey: "primary",
      targetClass: "REPLICA",
      targetRouteKey: "same-pool-target",
    }),
    (error: unknown) => error instanceof ReplicaTargetRouteBindingError
      && error.code === "REPLICA_TARGET_ROUTE_BINDING_TARGET_INVALID",
  );
  const binding = await store.register({
    tenantId: "tenant-a",
    namespaceId: "objects",
    primaryRouteKey: "primary",
    targetClass: "REPLICA",
    targetRouteKey: "replica",
  });
  assert.equal(binding.targetRouteKey, "replica");
  assert.deepEqual(await store.resolveForReplica({ replicaId, targetClass: "REPLICA" }), binding);

  await psql(`UPDATE tgs_group_pools SET state = 'DRAINING' WHERE pool_id = '${replicaPoolId}'`);
  assert.equal(await store.resolveForReplica({ replicaId, targetClass: "REPLICA" }), null);
});

test("real PostgreSQL repair journal persists pinned target evidence and fences later repair generations", {
  skip: !DATABASE_URL,
}, async () => {
  await resetRepairEvidenceFixture();
  const sql = new PsqlExecutor();
  const bindings = new PostgresReplicaTargetRouteBindingStore(sql);
  await bindings.register({
    tenantId: "tenant-a",
    namespaceId: "objects",
    primaryRouteKey: "primary",
    targetClass: "REPLICA",
    targetRouteKey: "replica",
  });
  const journal = new PostgresReplicaRepairAttemptJournal(sql);
  const source = new PostgresReplicaRepairCanonicalSource(sql);
  const replica = {
    replicaId,
    objectId,
    version: 1,
    replicaIndex: 1,
    targetClass: "REPLICA",
    repairGeneration: 0,
    updatedAt: new Date().toISOString(),
  };

  const canonical = await source.load(replica);
  assert.equal(canonical.length, 1);
  assert.equal(canonical[0].locator.fileId, "primary-file");

  const started = await journal.begin({
    replicaId,
    repairGeneration: 0,
    chunkIndex: 1,
    bytes: 3,
    sha256,
    targetGroupId: replicaGroupId,
    providerId: "hosted",
    botSlotId: "bot-b",
    chatId: "-1002",
    messageThreadId: 12,
  });
  assert.equal(started.uploadAllowed, true);
  assert.equal(started.attempt.targetGroupId, replicaGroupId);

  const committed = await journal.recordCommitted(started.attempt.attemptId, {
    providerId: "hosted",
    botSlotId: "bot-b",
    chatId: "-1002",
    messageThreadId: 12,
    messageId: 40,
    fileId: "replica-file",
  });
  assert.equal(committed.state, "COMMITTED");
  assert.equal(committed.locator?.fileId, "replica-file");
  assert.equal(committed.targetGroupId, replicaGroupId);

  const evidence0 = await journal.inspect({ replicaId, repairGeneration: 0 });
  assert.equal(evidence0.expectedChunks, 1);
  assert.equal(evidence0.attempts.length, 1);
  assert.equal(evidence0.attempts[0].state, "COMMITTED");
  assert.equal(evidence0.attempts[0].targetGroupId, replicaGroupId);

  await psql(`
    UPDATE tgs_object_replicas SET state = 'HEALTHY', last_error_code = NULL WHERE replica_id = '${replicaId}';
    UPDATE tgs_object_replicas SET state = 'DEGRADED', last_error_code = 'READ_FAILED' WHERE replica_id = '${replicaId}';
    UPDATE tgs_object_replicas SET state = 'REPAIRING' WHERE replica_id = '${replicaId}';
  `);
  const generation = parseCsv(await psql(`
    SELECT repair_generation FROM tgs_object_replicas WHERE replica_id = '${replicaId}'
  `));
  assert.deepEqual(generation, [{ repair_generation: "1" }]);

  assert.equal(await journal.getChunk({ replicaId, repairGeneration: 1, chunkIndex: 1 }), null);
  const evidence1 = await journal.inspect({ replicaId, repairGeneration: 1 });
  assert.equal(evidence1.expectedChunks, 1);
  assert.deepEqual(evidence1.attempts, []);
});
