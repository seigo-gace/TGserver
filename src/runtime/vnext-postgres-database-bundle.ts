import { SqlExecutor } from "../control/postgres-operation-ledger";
import { PostgresOperationLedger } from "../control/postgres-operation-ledger";
import { PostgresApiCredentialStore } from "../providers/api-credential-service";
import { PostgresLocatorBotSlotResolver } from "../providers/postgres-locator-bot-slot-resolver";
import { PostgresProviderReceiptStore } from "../providers/postgres-provider-receipt-store";
import { PostgresProviderBotRegistry } from "../providers/postgres-provider-registry";
import { PostgresGroupBotVerificationStore } from "../registry/postgres-group-bot-verification-store";
import { PostgresGroupCatalog } from "../registry/postgres-group-catalog";
import { PostgresRoutingRegistry } from "../registry/postgres-routing-registry";
import { PostgresTopicProvisioningJournal } from "../registry/postgres-topic-provisioning-journal";
import { PostgresRouteProvisioningRegistry } from "../registry/route-provisioning";
import { PostgresTenantControlRegistry } from "../registry/tenant-control-registry";
import { PostgresObjectChunkJournal } from "../storage/postgres-object-chunk-journal";
import { PostgresObjectDeleteJournal } from "../storage/postgres-object-delete-journal";
import { PostgresObjectDeleteLifecycle } from "../storage/postgres-object-delete-lifecycle";
import { PostgresObjectReplicaReadStore } from "../storage/postgres-object-replica-read-store";
import { PostgresObjectReplicaRepairQueue } from "../storage/postgres-object-replica-repair-queue";
import { PostgresVNextObjectReplicaStore } from "../storage/postgres-object-replica-store";
import { PostgresObjectRouteBindingStore } from "../storage/postgres-object-route-binding-store";
import { PostgresVNextObjectStore } from "../storage/postgres-object-store";
import { PostgresReplicaRepairAttemptJournal } from "../storage/postgres-replica-repair-attempt-journal";
import { PostgresReplicaRepairCanonicalSource } from "../storage/postgres-replica-repair-canonical-source";
import { PostgresReplicaTargetRouteBindingStore } from "../storage/postgres-replica-target-route-binding-store";
import { VNextPostgresRuntime } from "./vnext-postgres-runtime";

/**
 * One durable PostgreSQL ownership boundary for vNext.
 *
 * Every SQL-backed registry/store below is constructed from the exact same
 * SqlExecutor owned by one VNextPostgresRuntime. This prevents migration,
 * readiness and request/recovery stores from silently targeting different
 * databases or pools.
 *
 * This bundle does not connect to Telegram, start workers, run migrations or
 * activate routes. Those remain explicit higher-level composition actions.
 */
export type VNextPostgresDatabaseBundle = {
  runtime: VNextPostgresRuntime;
  sql: SqlExecutor;
  operationLedger: PostgresOperationLedger;
  credentials: PostgresApiCredentialStore;
  providers: PostgresProviderBotRegistry;
  providerReceipts: PostgresProviderReceiptStore;
  locatorBotSlots: PostgresLocatorBotSlotResolver;
  tenants: PostgresTenantControlRegistry;
  routes: PostgresRouteProvisioningRegistry;
  routing: PostgresRoutingRegistry;
  groups: PostgresGroupCatalog;
  groupBotVerifications: PostgresGroupBotVerificationStore;
  topicProvisioning: PostgresTopicProvisioningJournal;
  objects: PostgresVNextObjectStore;
  objectRoutes: PostgresObjectRouteBindingStore;
  objectChunks: PostgresObjectChunkJournal;
  objectDeletes: PostgresObjectDeleteJournal;
  objectDeleteLifecycle: PostgresObjectDeleteLifecycle;
  replicas: PostgresVNextObjectReplicaStore;
  replicaReads: PostgresObjectReplicaReadStore;
  replicaRepairQueue: PostgresObjectReplicaRepairQueue;
  replicaRepairAttempts: PostgresReplicaRepairAttemptJournal;
  replicaRepairCanonicalSource: PostgresReplicaRepairCanonicalSource;
  replicaTargets: PostgresReplicaTargetRouteBindingStore;
};

export function createVNextPostgresDatabaseBundle(
  runtime: VNextPostgresRuntime,
): VNextPostgresDatabaseBundle {
  const sql = runtime.sql;
  return {
    runtime,
    sql,
    operationLedger: new PostgresOperationLedger(sql),
    credentials: new PostgresApiCredentialStore(sql),
    providers: new PostgresProviderBotRegistry(sql),
    providerReceipts: new PostgresProviderReceiptStore(sql),
    locatorBotSlots: new PostgresLocatorBotSlotResolver(sql),
    tenants: new PostgresTenantControlRegistry(sql),
    routes: new PostgresRouteProvisioningRegistry(sql),
    routing: new PostgresRoutingRegistry(sql),
    groups: new PostgresGroupCatalog(sql),
    groupBotVerifications: new PostgresGroupBotVerificationStore(sql),
    topicProvisioning: new PostgresTopicProvisioningJournal(sql),
    objects: new PostgresVNextObjectStore(sql),
    objectRoutes: new PostgresObjectRouteBindingStore(sql),
    objectChunks: new PostgresObjectChunkJournal(sql),
    objectDeletes: new PostgresObjectDeleteJournal(sql),
    objectDeleteLifecycle: new PostgresObjectDeleteLifecycle(sql),
    replicas: new PostgresVNextObjectReplicaStore(sql),
    replicaReads: new PostgresObjectReplicaReadStore(sql),
    replicaRepairQueue: new PostgresObjectReplicaRepairQueue(sql),
    replicaRepairAttempts: new PostgresReplicaRepairAttemptJournal(sql),
    replicaRepairCanonicalSource: new PostgresReplicaRepairCanonicalSource(sql),
    replicaTargets: new PostgresReplicaTargetRouteBindingStore(sql),
  };
}
