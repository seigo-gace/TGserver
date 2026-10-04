import { PostgresOperationLedger, SqlExecutor } from "../control/postgres-operation-ledger";
import {
  ApiCredentialService,
  PostgresApiCredentialStore,
} from "../providers/api-credential-service";
import { PostgresProviderBotRegistry } from "../providers/postgres-provider-registry";
import {
  PostgresGroupBotVerificationStore,
  VerifiedGroupActivator,
} from "../registry/postgres-group-bot-verification-store";
import { PostgresGroupCatalog } from "../registry/postgres-group-catalog";
import { PostgresRoutingRegistry } from "../registry/postgres-routing-registry";
import { PostgresTopicProvisioningJournal } from "../registry/postgres-topic-provisioning-journal";
import { PostgresRouteProvisioningRegistry } from "../registry/route-provisioning";
import { PostgresTenantControlRegistry } from "../registry/tenant-control-registry";
import { VNextBootstrapRegistrar } from "../registry/vnext-bootstrap";
import { PostgresReplicaTargetRouteBindingStore } from "../storage/postgres-replica-target-route-binding-store";

export type VNextSqlControlPlane = {
  operationLedger: PostgresOperationLedger;
  tenantControl: PostgresTenantControlRegistry;
  routeControl: PostgresRouteProvisioningRegistry;
  routingRegistry: PostgresRoutingRegistry;
  providerRegistry: PostgresProviderBotRegistry;
  groupCatalog: PostgresGroupCatalog;
  groupVerifications: PostgresGroupBotVerificationStore;
  verifiedGroupActivator: VerifiedGroupActivator;
  topicJournal: PostgresTopicProvisioningJournal;
  credentialStore: PostgresApiCredentialStore;
  credentials: ApiCredentialService;
  bootstrap: VNextBootstrapRegistrar;
  replicaTargets: PostgresReplicaTargetRouteBindingStore;
};

/**
 * Composes the SQL-only vNext Control/Registry layer around one executor.
 *
 * Construction is deliberately side-effect free: it performs no SQL query,
 * migration, Telegram/Meili call, activation, or background-worker start.
 * External provider I/O and Data Plane policy remain separate composition
 * boundaries and can only run after the runtime gate is explicitly started.
 */
export function composeVNextSqlControlPlane(
  sql: SqlExecutor,
  input: { credentialPepper: string },
): VNextSqlControlPlane {
  const operationLedger = new PostgresOperationLedger(sql);
  const tenantControl = new PostgresTenantControlRegistry(sql);
  const routeControl = new PostgresRouteProvisioningRegistry(sql);
  const routingRegistry = new PostgresRoutingRegistry(sql);
  const providerRegistry = new PostgresProviderBotRegistry(sql);
  const groupCatalog = new PostgresGroupCatalog(sql);
  const groupVerifications = new PostgresGroupBotVerificationStore(sql);
  const verifiedGroupActivator = new VerifiedGroupActivator(groupVerifications, groupCatalog);
  const topicJournal = new PostgresTopicProvisioningJournal(sql);
  const credentialStore = new PostgresApiCredentialStore(sql);
  const credentials = new ApiCredentialService(credentialStore, input.credentialPepper);
  const bootstrap = new VNextBootstrapRegistrar(providerRegistry, groupCatalog);
  const replicaTargets = new PostgresReplicaTargetRouteBindingStore(sql);

  return {
    operationLedger,
    tenantControl,
    routeControl,
    routingRegistry,
    providerRegistry,
    groupCatalog,
    groupVerifications,
    verifiedGroupActivator,
    topicJournal,
    credentialStore,
    credentials,
    bootstrap,
    replicaTargets,
  };
}
