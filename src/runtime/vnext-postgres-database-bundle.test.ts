import test from "node:test";
import assert from "node:assert/strict";
import { PgPoolLike, PostgresPoolAdapter } from "../control/postgres-pool-adapter";
import { PostgresOperationLedger } from "../control/postgres-operation-ledger";
import { PostgresApiCredentialStore } from "../providers/api-credential-service";
import { PostgresProviderBotRegistry } from "../providers/postgres-provider-registry";
import { PostgresRoutingRegistry } from "../registry/postgres-routing-registry";
import { PostgresTenantControlRegistry } from "../registry/tenant-control-registry";
import { PostgresVNextObjectStore } from "../storage/postgres-object-store";
import { PostgresVNextObjectReplicaStore } from "../storage/postgres-object-replica-store";
import { PostgresReplicaRepairAttemptJournal } from "../storage/postgres-replica-repair-attempt-journal";
import { composeVNextPostgresDatabaseBundle } from "./vnext-postgres-database-bundle";
import { VNextPostgresRuntime } from "./vnext-postgres-runtime";

class FakePool implements PgPoolLike {
  queries: string[] = [];
  closes = 0;

  async query(text: string) {
    this.queries.push(text);
    return { rows: [] };
  }

  async connect() {
    return {
      query: async (text: string) => {
        this.queries.push(text);
        return { rows: [] };
      },
      release() {},
    };
  }

  async end() {
    this.closes++;
  }
}

test("database bundle reuses one SQL adapter across existing control plane and data stores without I/O", async () => {
  const pool = new FakePool();
  const sql = new PostgresPoolAdapter(pool);
  const runtime = new VNextPostgresRuntime(sql, "/not-used/migrations");
  const bundle = composeVNextPostgresDatabaseBundle(sql, { credentialPepper: "test-pepper" });

  assert.equal(bundle.sql, runtime.sql);
  assert.equal(pool.queries.length, 0);

  assert.ok(bundle.control.operationLedger instanceof PostgresOperationLedger);
  assert.ok(bundle.control.credentialStore instanceof PostgresApiCredentialStore);
  assert.ok(bundle.control.providerRegistry instanceof PostgresProviderBotRegistry);
  assert.ok(bundle.control.tenantControl instanceof PostgresTenantControlRegistry);
  assert.ok(bundle.control.routingRegistry instanceof PostgresRoutingRegistry);
  assert.ok(bundle.objects instanceof PostgresVNextObjectStore);
  assert.ok(bundle.replicas instanceof PostgresVNextObjectReplicaStore);
  assert.ok(bundle.replicaRepairAttempts instanceof PostgresReplicaRepairAttemptJournal);

  const readiness = await runtime.readiness();
  assert.deepEqual(readiness, { ready: true });
  assert.equal(pool.queries.length, 1);

  await runtime.close();
  await runtime.close();
  assert.equal(pool.closes, 1);
});
