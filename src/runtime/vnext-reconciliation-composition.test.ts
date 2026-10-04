import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { ObjectOperationReconciler } from "../reconcile/object-operation-reconciler";
import { ObjectOperationReconciliationWorker } from "../reconcile/object-operation-reconciliation-worker";
import { OperationReconciler } from "../reconcile/operation-reconciler";
import { ReconciliationWorker } from "../reconcile/reconciliation-worker";
import { ReplicaRepairReconciler } from "../reconcile/replica-repair-reconciler";
import { ReplicaRepairReconciliationWorker } from "../reconcile/replica-repair-reconciliation-worker";
import { CompositeVNextRuntimeWorker } from "./vnext-background-workers";
import { composeVNextPostgresDatabaseBundle } from "./vnext-postgres-database-bundle";
import { composeVNextReconciliation } from "./vnext-reconciliation-composition";
import { VNextReplicaRepairWorker } from "./vnext-replica-repair-worker";

class SilentSql implements SqlExecutor {
  calls = 0;
  async query<T extends Record<string, unknown>>(): Promise<SqlQueryResult<T>> {
    this.calls += 1;
    return { rows: [] };
  }
}

test("reconciliation composition creates four bounded workers without SQL/provider I/O", () => {
  const sql = new SilentSql();
  const database = composeVNextPostgresDatabaseBundle(sql, {
    credentialPepper: "reconcile-test-pepper",
  });
  let externalCalls = 0;
  const composed = composeVNextReconciliation({
    database,
    objectDownloads: {
      async resolve() {
        externalCalls += 1;
        throw new Error("MUST_NOT_RUN_DURING_COMPOSITION");
      },
    },
    replicaMaterializer: {
      async materialize() {
        externalCalls += 1;
        throw new Error("MUST_NOT_RUN_DURING_COMPOSITION");
      },
    },
    event: { intervalMs: 1000, minimumUncertainAgeMs: 1000, batchLimit: 10 },
    object: { intervalMs: 1000, minimumUncertainAgeMs: 1000, batchLimit: 10 },
    replicaRepair: { intervalMs: 1000, minimumDegradedAgeMs: 1000, batchLimit: 10 },
    replicaReconciliation: { intervalMs: 1000, minimumRepairingAgeMs: 1000, batchLimit: 10 },
  });

  assert.equal(sql.calls, 0);
  assert.equal(externalCalls, 0);
  assert.ok(composed.eventReconciler instanceof OperationReconciler);
  assert.ok(composed.eventWorker instanceof ReconciliationWorker);
  assert.ok(composed.objectReconciler instanceof ObjectOperationReconciler);
  assert.ok(composed.objectWorker instanceof ObjectOperationReconciliationWorker);
  assert.ok(composed.replicaRepairWorker instanceof VNextReplicaRepairWorker);
  assert.ok(composed.replicaReconciler instanceof ReplicaRepairReconciler);
  assert.ok(composed.replicaReconciliationWorker instanceof ReplicaRepairReconciliationWorker);
  assert.ok(composed.worker instanceof CompositeVNextRuntimeWorker);
});
