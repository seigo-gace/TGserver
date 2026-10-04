import { SqlExecutor } from "../control/postgres-operation-ledger";
import { PostgresLocatorBotSlotResolver } from "../providers/postgres-locator-bot-slot-resolver";
import { PostgresProviderReceiptStore } from "../providers/postgres-provider-receipt-store";
import { PostgresObjectOperationRecoveryStore } from "../reconcile/postgres-object-operation-recovery-store";
import { PostgresObjectChunkJournal } from "../storage/postgres-object-chunk-journal";
import { PostgresObjectDeleteJournal } from "../storage/postgres-object-delete-journal";
import { PostgresObjectDeleteLifecycle } from "../storage/postgres-object-delete-lifecycle";
import { PostgresObjectOperationIntentStore } from "../storage/postgres-object-operation-intent-store";
import { PostgresObjectReplicaReadStore } from "../storage/postgres-object-replica-read-store";
import { PostgresObjectReplicaRepairQueue } from "../storage/postgres-object-replica-repair-queue";
import { PostgresVNextObjectReplicaStore } from "../storage/postgres-object-replica-store";
import { PostgresObjectRouteBindingStore } from "../storage/postgres-object-route-binding-store";
import { PostgresVNextObjectStore } from "../storage/postgres-object-store";
import { PostgresReplicaRepairAttemptJournal } from "../storage/postgres-replica-repair-attempt-journal";
import { PostgresReplicaRepairCanonicalSource } from "../storage/postgres-replica-repair-canonical-source";
import {
  composeVNextSqlControlPlane,
  VNextSqlControlPlane,
} from "./vnext-sql-control-plane";

/**
 * One SQL composition boundary for all vNext durable state.
 *
 * Control/Registry resources are delegated to the existing SQL Control Plane
 * composer. This bundle adds Data Plane Object/Replica/Repair stores using the
 * exact same SqlExecutor. It therefore does not duplicate control composition
 * and cannot accidentally point control, data, and recovery state at different
 * databases.
 *
 * Construction performs no SQL query, migration, Telegram/Meili call,
 * activation, or worker start.
 */
export type VNextPostgresDatabaseBundle = {
  sql: SqlExecutor;
  control: VNextSqlControlPlane;
  providerReceipts: PostgresProviderReceiptStore;
  locatorBotSlots: PostgresLocatorBotSlotResolver;
  objects: PostgresVNextObjectStore;
  objectRoutes: PostgresObjectRouteBindingStore;
  objectIntents: PostgresObjectOperationIntentStore;
  objectRecovery: PostgresObjectOperationRecoveryStore;
  objectChunks: PostgresObjectChunkJournal;
  objectDeletes: PostgresObjectDeleteJournal;
  objectDeleteLifecycle: PostgresObjectDeleteLifecycle;
  replicas: PostgresVNextObjectReplicaStore;
  replicaReads: PostgresObjectReplicaReadStore;
  replicaRepairQueue: PostgresObjectReplicaRepairQueue;
  replicaRepairAttempts: PostgresReplicaRepairAttemptJournal;
  replicaRepairCanonicalSource: PostgresReplicaRepairCanonicalSource;
};

export function composeVNextPostgresDatabaseBundle(
  sql: SqlExecutor,
  input: { credentialPepper: string },
): VNextPostgresDatabaseBundle {
  return {
    sql,
    control: composeVNextSqlControlPlane(sql, input),
    providerReceipts: new PostgresProviderReceiptStore(sql),
    locatorBotSlots: new PostgresLocatorBotSlotResolver(sql),
    objects: new PostgresVNextObjectStore(sql),
    objectRoutes: new PostgresObjectRouteBindingStore(sql),
    objectIntents: new PostgresObjectOperationIntentStore(sql),
    objectRecovery: new PostgresObjectOperationRecoveryStore(sql),
    objectChunks: new PostgresObjectChunkJournal(sql),
    objectDeletes: new PostgresObjectDeleteJournal(sql),
    objectDeleteLifecycle: new PostgresObjectDeleteLifecycle(sql),
    replicas: new PostgresVNextObjectReplicaStore(sql),
    replicaReads: new PostgresObjectReplicaReadStore(sql),
    replicaRepairQueue: new PostgresObjectReplicaRepairQueue(sql),
    replicaRepairAttempts: new PostgresReplicaRepairAttemptJournal(sql),
    replicaRepairCanonicalSource: new PostgresReplicaRepairCanonicalSource(sql),
  };
}
