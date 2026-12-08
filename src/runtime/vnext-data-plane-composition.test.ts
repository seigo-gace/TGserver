import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { ProviderPoolObjectUploadDispatcher } from "../providers/telegram/provider-pool-object-dispatcher";
import { composeVNextPostgresDatabaseBundle } from "./vnext-postgres-database-bundle";
import { composeVNextDataPlane } from "./vnext-data-plane-composition";
import { VNextIngestCoordinator } from "../ingest/vnext-pipeline";
import { PostgresVNextRouteResolver } from "../routing/postgres-route-resolver";
import { VNextNativeObjectRuntime } from "./vnext-native-object-runtime";
import { VNextObjectDeleteCoordinator } from "./vnext-object-delete-coordinator";
import { VNextResilientObjectReader } from "./vnext-resilient-object-reader";
import { VNextObjectReadCoordinator } from "./vnext-object-read-coordinator";
import { VNextObjectWriteCoordinator } from "./vnext-object-write-coordinator";

class SilentSql implements SqlExecutor {
  calls = 0;
  async query<T extends Record<string, unknown>>(): Promise<SqlQueryResult<T>> {
    this.calls++;
    return { rows: [] };
  }
}

test("Data Plane composition is side-effect free and reuses the SQL database bundle", async () => {
  const sql = new SilentSql();
  const database = composeVNextPostgresDatabaseBundle(sql, {
    credentialPepper: "data-plane-test-pepper",
  });
  let externalCalls = 0;

  const composed = composeVNextDataPlane({
    database,
    eventCommitter: {
      async commit() {
        externalCalls++;
        throw new Error("MUST_NOT_RUN_DURING_COMPOSITION");
      },
    },
    eventIndexer: {
      async add() {
        externalCalls++;
        throw new Error("MUST_NOT_RUN_DURING_COMPOSITION");
      },
    },
    objectUploadDispatcher: {
      async resolve() {
        externalCalls++;
        throw new Error("MUST_NOT_RUN_DURING_COMPOSITION");
      },
    } as unknown as ProviderPoolObjectUploadDispatcher,
    objectReadTransports: {
      async resolve() {
        externalCalls++;
        throw new Error("MUST_NOT_RUN_DURING_COMPOSITION");
      },
    },
    objectDeleteTransports: {
      async resolve() {
        externalCalls++;
        throw new Error("MUST_NOT_RUN_DURING_COMPOSITION");
      },
    },
    objectRouteKeys: {
      resolve() {
        externalCalls++;
        throw new Error("MUST_NOT_RUN_DURING_COMPOSITION");
      },
    },
    objectWritePolicy: {
      transport: { chunkBytes: 1, maxChunks: 1 },
      encryption: { profile: "none" },
    },
    objectReadConcurrency: 1,
  });

  assert.equal(sql.calls, 0);
  assert.equal(externalCalls, 0);
  assert.ok(composed.routeResolver instanceof PostgresVNextRouteResolver);
  assert.ok(composed.ingest instanceof VNextIngestCoordinator);
  assert.ok(composed.objectWriter instanceof VNextObjectWriteCoordinator);
  assert.ok(composed.objectReader instanceof VNextObjectReadCoordinator);
  assert.ok(composed.resilientObjectReader instanceof VNextResilientObjectReader);
  assert.ok(composed.objectDeleter instanceof VNextObjectDeleteCoordinator);
  assert.ok(composed.objects instanceof VNextNativeObjectRuntime);

  // Exercise the actual composed public Object runtime, not just a reader in isolation.
  let primaryCalls = 0;
  let replicaLookups = 0;
  const objectId = "11111111-1111-4111-8111-111111111111";
  composed.objectReader.read = async () => { primaryCalls++; throw new Error("PRIMARY_UNAVAILABLE"); };
  database.objects.getCurrentManifest = async () => ({
    schema: "tgs.object.manifest.v2", objectId, version: 1, logicalBytes: 0,
    sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    encryption: { profile: "none" }, layout: "chunked", chunks: [],
  });
  database.replicaReads.listHealthyCandidates = async () => { replicaLookups++; return []; };
  await assert.rejects(composed.objects.read({ tenantId: "tenant-a", namespaceId: "objects", objectId }), /OBJECT_REPLICA_UNAVAILABLE/);
  assert.equal(primaryCalls, 1);
  assert.equal(replicaLookups, 1);
});
