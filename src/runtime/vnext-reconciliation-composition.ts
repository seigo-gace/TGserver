import { ObjectOperationReconciler } from "../reconcile/object-operation-reconciler";
import {
  ObjectOperationReconciliationWorker,
  ObjectOperationReconciliationWorkerOptions,
} from "../reconcile/object-operation-reconciliation-worker";
import { OperationReconciler } from "../reconcile/operation-reconciler";
import { PostgresEventReconciliationCandidateSource } from "../reconcile/postgres-event-reconciliation-candidates";
import { ReceiptEvidenceResolver } from "../reconcile/receipt-evidence-resolver";
import { ReconciliationWorker, ReconciliationWorkerOptions } from "../reconcile/reconciliation-worker";
import { JournalReplicaRepairEvidenceResolver } from "../reconcile/replica-repair-journal-evidence";
import { ReplicaRepairReconciler } from "../reconcile/replica-repair-reconciler";
import {
  ReplicaRepairReconciliationWorker,
  ReplicaRepairReconciliationWorkerOptions,
} from "../reconcile/replica-repair-reconciliation-worker";
import { ObjectLocatorTransportResolver } from "./vnext-object-read-coordinator";
import { VNextPostgresDatabaseBundle } from "./vnext-postgres-database-bundle";
import {
  ReplicaPhysicalMaterializer,
  ReplicaRepairWorkerOptions,
  VNextReplicaRepairWorker,
} from "./vnext-replica-repair-worker";
import { CompositeVNextRuntimeWorker } from "./vnext-background-workers";

export type VNextReconciliationCompositionInput = {
  database: VNextPostgresDatabaseBundle;
  objectDownloads: ObjectLocatorTransportResolver;
  replicaMaterializer: ReplicaPhysicalMaterializer;
  event: ReconciliationWorkerOptions;
  object: ObjectOperationReconciliationWorkerOptions;
  replicaRepair: ReplicaRepairWorkerOptions;
  replicaReconciliation: ReplicaRepairReconciliationWorkerOptions;
};

export type VNextReconciliationComposition = {
  eventReconciler: OperationReconciler;
  eventWorker: ReconciliationWorker;
  objectReconciler: ObjectOperationReconciler;
  objectWorker: ObjectOperationReconciliationWorker;
  replicaRepairWorker: VNextReplicaRepairWorker;
  replicaReconciler: ReplicaRepairReconciler;
  replicaReconciliationWorker: ReplicaRepairReconciliationWorker;
  worker: CompositeVNextRuntimeWorker;
};

/**
 * Composes every bounded vNext recovery worker around one PostgreSQL bundle.
 *
 * EVENT_INGEST candidates are selected independently from Object recovery so a
 * backlog in one domain cannot consume the other's bounded batch. Native Object
 * recovery uses immutable intents plus Object journals. Replica repair and its
 * stale-claim reconciliation remain separate workers because the former may do
 * provider I/O while the latter is evidence-only.
 *
 * Construction is side-effect free. No timer starts until the returned
 * CompositeVNextRuntimeWorker is started by the runtime gate.
 */
export function composeVNextReconciliation(
  input: VNextReconciliationCompositionInput,
): VNextReconciliationComposition {
  const eventCandidates = new PostgresEventReconciliationCandidateSource(
    input.database.sql,
    input.database.control.operationLedger,
  );
  const eventReconciler = new OperationReconciler(
    input.database.control.operationLedger,
    new ReceiptEvidenceResolver(input.database.providerReceipts),
    eventCandidates,
  );
  const eventWorker = new ReconciliationWorker(eventReconciler, input.event);

  const objectReconciler = new ObjectOperationReconciler(
    input.database.control.operationLedger,
    input.database.objectRecovery,
    input.database.objects,
    input.database.objectDeleteLifecycle,
  );
  const objectWorker = new ObjectOperationReconciliationWorker(
    objectReconciler,
    input.object,
  );

  const replicaRepairWorker = new VNextReplicaRepairWorker(
    input.database.replicaRepairQueue,
    input.database.replicas,
    input.replicaMaterializer,
    input.replicaRepair,
  );
  const replicaEvidence = new JournalReplicaRepairEvidenceResolver(
    input.database.replicaRepairAttempts,
    input.objectDownloads,
  );
  const replicaReconciler = new ReplicaRepairReconciler(
    input.database.replicaRepairQueue,
    input.database.replicas,
    replicaEvidence,
  );
  const replicaReconciliationWorker = new ReplicaRepairReconciliationWorker(
    replicaReconciler,
    input.replicaReconciliation,
  );

  const worker = new CompositeVNextRuntimeWorker([
    eventWorker,
    objectWorker,
    replicaRepairWorker,
    replicaReconciliationWorker,
  ]);

  return {
    eventReconciler,
    eventWorker,
    objectReconciler,
    objectWorker,
    replicaRepairWorker,
    replicaReconciler,
    replicaReconciliationWorker,
    worker,
  };
}
