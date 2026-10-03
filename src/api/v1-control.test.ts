import test from "node:test";
import assert from "node:assert/strict";
import {
  V1ControlApi,
  V1ControlAuthorizationError,
  V1ControlAuthorizer,
  V1CredentialControl,
  V1ReplicaTargetControl,
  V1RouteControl,
  V1TenantControl,
} from "./v1-control";
import { ApiCredentialError } from "../providers/api-credential-service";
import { TenantControlConflictError } from "../registry/tenant-control-registry";

class AllowAuthorizer implements V1ControlAuthorizer {
  readonly actions: string[] = [];
  constructor(private readonly deny?: "CONTROL_UNAUTHORIZED" | "CONTROL_FORBIDDEN") {}
  async authorize(input: { authorization?: string; action: string }): Promise<void> {
    this.actions.push(input.action);
    if (this.deny) throw new V1ControlAuthorizationError(this.deny);
  }
}

class FakeTenants implements V1TenantControl {
  calls: string[] = [];
  async registerTenant(tenantId: string) { this.calls.push(`registerTenant:${tenantId}`); return { tenantId, state: "PROVISIONING" as const }; }
  async activateTenant(tenantId: string) { this.calls.push(`activateTenant:${tenantId}`); return { tenantId, state: "ACTIVE" as const }; }
  async registerNamespace(input: { tenantId: string; namespaceId: string }) { this.calls.push(`registerNamespace:${input.tenantId}:${input.namespaceId}`); return { ...input, state: "PROVISIONING" as const }; }
  async activateNamespace(input: { tenantId: string; namespaceId: string }) { this.calls.push(`activateNamespace:${input.tenantId}:${input.namespaceId}`); return { ...input, state: "ACTIVE" as const }; }
  async registerEntitlement(input: { tenantId: string; namespaceId: string; capability: string; entitlementId?: string }) {
    this.calls.push(`registerEntitlement:${input.capability}`);
    return { entitlementId: input.entitlementId ?? "ent-1", tenantId: input.tenantId, namespaceId: input.namespaceId, capability: input.capability, state: "PROVISIONING" as const };
  }
  async activateEntitlement(entitlementId: string) { this.calls.push(`activateEntitlement:${entitlementId}`); return { entitlementId, tenantId: "tenant-a", namespaceId: "events", capability: "event:write", state: "ACTIVE" as const }; }
}

class FakeRoutes implements V1RouteControl {
  async registerRoute(input: { tenantId: string; namespaceId: string; routeKey: string; poolKey: string; routeId?: string }) {
    return { routeId: input.routeId ?? "route-1", tenantId: input.tenantId, namespaceId: input.namespaceId, routeKey: input.routeKey, poolId: "pool-1", state: "READ_ONLY" as const, activeGeneration: 0, createdAt: "2026-10-03T00:00:00Z", updatedAt: "2026-10-03T00:00:00Z" };
  }
  async activateRoute(routeId: string) {
    return { routeId, tenantId: "tenant-a", namespaceId: "events", routeKey: "route-x", poolId: "pool-1", state: "ACTIVE" as const, activeGeneration: 0, createdAt: "2026-10-03T00:00:00Z", updatedAt: "2026-10-03T00:00:00Z" };
  }
}

class FakeReplicaTargets implements V1ReplicaTargetControl {
  calls: string[] = [];
  async register(input: { tenantId: string; namespaceId: string; primaryRouteKey: string; targetClass: string; targetRouteKey: string }) {
    this.calls.push(`${input.primaryRouteKey}:${input.targetClass}:${input.targetRouteKey}`);
    return { ...input };
  }
}

class FakeCredentials implements V1CredentialControl {
  revoked: string[] = [];
  issued: Array<{ tenantId: string; namespaceId: string; scopes: string[]; idempotencyKey: string }> = [];
  replayed = false;
  async issue(input: { tenantId: string; namespaceId: string; scopes: string[]; idempotencyKey: string }) {
    this.issued.push({ ...input, scopes: [...input.scopes] });
    return {
      token: "one-time-token",
      credential: { credentialId: "cred-1", tenantId: input.tenantId, namespaceId: input.namespaceId, scopes: input.scopes, state: "ACTIVE" as const },
      replayed: this.replayed,
    };
  }
  async revoke(credentialId: string) { this.revoked.push(credentialId); }
}

function build(authorizer = new AllowAuthorizer()) {
  const tenants = new FakeTenants();
  const routes = new FakeRoutes();
  const credentials = new FakeCredentials();
  const replicaTargets = new FakeReplicaTargets();
  return {
    authorizer,
    tenants,
    routes,
    credentials,
    replicaTargets,
    control: new V1ControlApi(authorizer, tenants, routes, credentials, replicaTargets),
  };
}

test("control plane authorizes each privileged operation before mutating state", async () => {
  const ctx = build();
  const created = await ctx.control.registerTenant("Bearer control", { tenant_id: "tenant-a" });
  assert.equal(created.statusCode, 201);
  assert.deepEqual(created.body, { tenant_id: "tenant-a", state: "PROVISIONING" });
  assert.deepEqual(ctx.authorizer.actions, ["tenant:provision"]);
  assert.deepEqual(ctx.tenants.calls, ["registerTenant:tenant-a"]);
});

test("control auth failure prevents mutation", async () => {
  const ctx = build(new AllowAuthorizer("CONTROL_FORBIDDEN"));
  const response = await ctx.control.registerTenant("Bearer bad", { tenant_id: "tenant-a" });
  assert.equal(response.statusCode, 403);
  assert.equal(response.body.code, "CONTROL_FORBIDDEN");
  assert.equal(ctx.tenants.calls.length, 0);
});

test("credential issue requires Idempotency-Key and exposes whether the exact issuance was replayed", async () => {
  const ctx = build();
  const issued = await ctx.control.issueCredential(
    "Bearer control",
    "provision-event-credential-001",
    {
      tenant_id: "tenant-a",
      namespace_id: "events",
      scopes: ["event:write"],
    },
  );
  assert.equal(issued.statusCode, 201);
  assert.equal(issued.body.token, "one-time-token");
  assert.equal(issued.body.replayed, false);
  assert.deepEqual(issued.body.credential, {
    credential_id: "cred-1",
    tenant_id: "tenant-a",
    namespace_id: "events",
    scopes: ["event:write"],
    state: "ACTIVE",
  });
  assert.deepEqual(ctx.credentials.issued, [{
    tenantId: "tenant-a",
    namespaceId: "events",
    scopes: ["event:write"],
    idempotencyKey: "provision-event-credential-001",
  }]);

  ctx.credentials.replayed = true;
  const replay = await ctx.control.issueCredential(
    "Bearer control",
    "provision-event-credential-001",
    {
      tenant_id: "tenant-a",
      namespace_id: "events",
      scopes: ["event:write"],
    },
  );
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.replayed, true);

  const revoked = await ctx.control.revokeCredential("Bearer control", "cred-1");
  assert.equal(revoked.statusCode, 200);
  assert.deepEqual(ctx.credentials.revoked, ["cred-1"]);
  assert.deepEqual(ctx.authorizer.actions, ["credential:issue", "credential:issue", "credential:revoke"]);
});

test("credential issue without Idempotency-Key fails before credential mutation", async () => {
  const ctx = build();
  const response = await ctx.control.issueCredential("Bearer control", undefined, {
    tenant_id: "tenant-a",
    namespace_id: "events",
    scopes: ["event:write"],
  });
  assert.equal(response.statusCode, 422);
  assert.equal(response.body.code, "IDEMPOTENCY_KEY_REQUIRED");
  assert.deepEqual(ctx.credentials.issued, []);
});

test("credential idempotency conflict is surfaced as 409", async () => {
  const ctx = build();
  ctx.credentials.issue = async () => { throw new ApiCredentialError("API_CREDENTIAL_IDEMPOTENCY_CONFLICT"); };
  const response = await ctx.control.issueCredential("Bearer control", "credential-key-001", {
    tenant_id: "tenant-a",
    namespace_id: "events",
    scopes: ["event:write"],
  });
  assert.equal(response.statusCode, 409);
  assert.equal(response.body.code, "API_CREDENTIAL_IDEMPOTENCY_CONFLICT");
});

test("route control response hides physical pool and Telegram placement", async () => {
  const ctx = build();
  const response = await ctx.control.registerRoute("Bearer control", {
    tenant_id: "tenant-a",
    namespace_id: "events",
    route_key: "route-x",
    pool_key: "event-hot",
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.body.route_id, "route-1");
  assert.equal("pool_id" in response.body, false);
  assert.equal("chat_id" in response.body, false);
});

test("Replica target binding is separately authorized, registration-only, and hides physical placement", async () => {
  const ctx = build();
  const response = await ctx.control.registerReplicaTarget("Bearer control", {
    tenant_id: "tenant-a",
    namespace_id: "objects",
    primary_route_key: "primary",
    target_class: "REPLICA",
    target_route_key: "replica",
  });
  assert.equal(response.statusCode, 201);
  assert.deepEqual(response.body, {
    tenant_id: "tenant-a",
    namespace_id: "objects",
    primary_route_key: "primary",
    target_class: "REPLICA",
    target_route_key: "replica",
    activation_performed: false,
  });
  assert.deepEqual(ctx.replicaTargets.calls, ["primary:REPLICA:replica"]);
  assert.deepEqual(ctx.authorizer.actions, ["replica-target:provision"]);
  assert.equal("group_id" in response.body, false);
  assert.equal("chat_id" in response.body, false);
});

test("Replica target control fails closed when runtime wiring is absent", async () => {
  const control = new V1ControlApi(
    new AllowAuthorizer(),
    new FakeTenants(),
    new FakeRoutes(),
    new FakeCredentials(),
  );
  const response = await control.registerReplicaTarget("Bearer control", {
    tenant_id: "tenant-a",
    namespace_id: "objects",
    primary_route_key: "primary",
    target_class: "REPLICA",
    target_route_key: "replica",
  });
  assert.equal(response.statusCode, 422);
  assert.equal(response.body.code, "REPLICA_TARGET_CONTROL_UNAVAILABLE");
});

test("domain lifecycle conflicts are returned as 409", async () => {
  const tenants = new FakeTenants();
  tenants.registerTenant = async () => { throw new TenantControlConflictError("TENANT_REGISTER_CONFLICT"); };
  const control = new V1ControlApi(new AllowAuthorizer(), tenants, new FakeRoutes(), new FakeCredentials());
  const response = await control.registerTenant("Bearer control", { tenant_id: "tenant-a" });
  assert.equal(response.statusCode, 409);
  assert.equal(response.body.code, "TENANT_REGISTER_CONFLICT");
});
