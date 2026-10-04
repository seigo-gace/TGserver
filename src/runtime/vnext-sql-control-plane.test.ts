import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import { ApiCredentialError, ApiCredentialService, PostgresApiCredentialStore } from "../providers/api-credential-service";
import { PostgresProviderBotRegistry } from "../providers/postgres-provider-registry";
import { PostgresGroupBotVerificationStore, VerifiedGroupActivator } from "../registry/postgres-group-bot-verification-store";
import { PostgresGroupCatalog } from "../registry/postgres-group-catalog";
import { PostgresRoutingRegistry } from "../registry/postgres-routing-registry";
import { PostgresTopicProvisioningJournal } from "../registry/postgres-topic-provisioning-journal";
import { PostgresRouteProvisioningRegistry } from "../registry/route-provisioning";
import { PostgresTenantControlRegistry } from "../registry/tenant-control-registry";
import { VNextBootstrapRegistrar } from "../registry/vnext-bootstrap";
import { PostgresReplicaTargetRouteBindingStore } from "../storage/postgres-replica-target-route-binding-store";
import { composeVNextSqlControlPlane } from "./vnext-sql-control-plane";

class SilentSql implements SqlExecutor {
  calls = 0;
  async query<T extends Record<string, unknown>>(): Promise<SqlQueryResult<T>> {
    this.calls++;
    return { rows: [] };
  }
}

test("SQL control composition constructs all durable primitives without querying or activating anything", () => {
  const sql = new SilentSql();
  const composed = composeVNextSqlControlPlane(sql, { credentialPepper: "control-plane-pepper" });

  assert.equal(sql.calls, 0);
  assert.ok(composed.tenantControl instanceof PostgresTenantControlRegistry);
  assert.ok(composed.routeControl instanceof PostgresRouteProvisioningRegistry);
  assert.ok(composed.routingRegistry instanceof PostgresRoutingRegistry);
  assert.ok(composed.providerRegistry instanceof PostgresProviderBotRegistry);
  assert.ok(composed.groupCatalog instanceof PostgresGroupCatalog);
  assert.ok(composed.groupVerifications instanceof PostgresGroupBotVerificationStore);
  assert.ok(composed.verifiedGroupActivator instanceof VerifiedGroupActivator);
  assert.ok(composed.topicJournal instanceof PostgresTopicProvisioningJournal);
  assert.ok(composed.credentialStore instanceof PostgresApiCredentialStore);
  assert.ok(composed.credentials instanceof ApiCredentialService);
  assert.ok(composed.bootstrap instanceof VNextBootstrapRegistrar);
  assert.ok(composed.replicaTargets instanceof PostgresReplicaTargetRouteBindingStore);
});

test("SQL control composition fails closed when credential derivation secret is missing", () => {
  const sql = new SilentSql();
  assert.throws(
    () => composeVNextSqlControlPlane(sql, { credentialPepper: "" }),
    (error: unknown) => error instanceof ApiCredentialError
      && error.code === "API_CREDENTIAL_PEPPER_REQUIRED",
  );
  assert.equal(sql.calls, 0);
});
