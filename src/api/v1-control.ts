import { Router } from "express";
import {
  ApiCredentialError,
  ApiCredentialRecord,
} from "../providers/api-credential-service";
import {
  EntitlementRecord,
  NamespaceRecord,
  TenantControlConflictError,
  TenantRecord,
} from "../registry/tenant-control-registry";
import {
  RouteProvisioningConflictError,
  RouteRecord,
} from "../registry/route-provisioning";
import {
  ReplicaTargetRouteBinding,
  ReplicaTargetRouteBindingError,
} from "../storage/postgres-replica-target-route-binding-store";

export type V1ControlAction =
  | "tenant:provision"
  | "namespace:provision"
  | "entitlement:provision"
  | "route:provision"
  | "replica-target:provision"
  | "credential:issue"
  | "credential:revoke";

export class V1ControlAuthorizationError extends Error {
  constructor(public readonly code: "CONTROL_UNAUTHORIZED" | "CONTROL_FORBIDDEN") {
    super(code);
    this.name = "V1ControlAuthorizationError";
  }
}

export interface V1ControlAuthorizer {
  authorize(input: {
    authorization?: string;
    action: V1ControlAction;
  }): Promise<void>;
}

export interface V1TenantControl {
  registerTenant(tenantId: string): Promise<TenantRecord>;
  activateTenant(tenantId: string): Promise<TenantRecord>;
  registerNamespace(input: { tenantId: string; namespaceId: string }): Promise<NamespaceRecord>;
  activateNamespace(input: { tenantId: string; namespaceId: string }): Promise<NamespaceRecord>;
  registerEntitlement(input: {
    tenantId: string;
    namespaceId: string;
    capability: string;
    entitlementId?: string;
  }): Promise<EntitlementRecord>;
  activateEntitlement(entitlementId: string): Promise<EntitlementRecord>;
}

export interface V1RouteControl {
  registerRoute(input: {
    tenantId: string;
    namespaceId: string;
    routeKey: string;
    poolKey: string;
    routeId?: string;
  }): Promise<RouteRecord>;
  activateRoute(routeId: string): Promise<RouteRecord>;
}

export interface V1ReplicaTargetControl {
  register(input: {
    tenantId: string;
    namespaceId: string;
    primaryRouteKey: string;
    targetClass: string;
    targetRouteKey: string;
  }): Promise<ReplicaTargetRouteBinding>;
}

export interface V1CredentialControl {
  issue(input: {
    tenantId: string;
    namespaceId: string;
    scopes: string[];
    idempotencyKey: string;
  }): Promise<{ token: string; credential: ApiCredentialRecord; replayed: boolean }>;
  revoke(credentialId: string): Promise<void>;
}

export type V1ControlResponse = {
  statusCode: number;
  body: Record<string, unknown>;
};

function bodyRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("CONTROL_BODY_INVALID");
  return value as Record<string, unknown>;
}

function required(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(code);
  return value.trim();
}

function optional(value: unknown, code: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return required(value, code);
}

function scopeList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error("API_SCOPES_REQUIRED");
  return value.map((item) => required(item, "API_SCOPE_REQUIRED"));
}

function tenantBody(record: TenantRecord): Record<string, unknown> {
  return { tenant_id: record.tenantId, state: record.state };
}

function namespaceBody(record: NamespaceRecord): Record<string, unknown> {
  return { tenant_id: record.tenantId, namespace_id: record.namespaceId, state: record.state };
}

function entitlementBody(record: EntitlementRecord): Record<string, unknown> {
  return {
    entitlement_id: record.entitlementId,
    tenant_id: record.tenantId,
    namespace_id: record.namespaceId,
    capability: record.capability,
    state: record.state,
  };
}

function routeBody(record: RouteRecord): Record<string, unknown> {
  return {
    route_id: record.routeId,
    tenant_id: record.tenantId,
    namespace_id: record.namespaceId,
    route_key: record.routeKey,
    state: record.state,
    active_generation: record.activeGeneration,
  };
}

function replicaTargetBody(record: ReplicaTargetRouteBinding): Record<string, unknown> {
  return {
    tenant_id: record.tenantId,
    namespace_id: record.namespaceId,
    primary_route_key: record.primaryRouteKey,
    target_class: record.targetClass,
    target_route_key: record.targetRouteKey,
    activation_performed: false,
  };
}

function credentialBody(record: ApiCredentialRecord): Record<string, unknown> {
  return {
    credential_id: record.credentialId,
    tenant_id: record.tenantId,
    namespace_id: record.namespaceId,
    scopes: [...record.scopes],
    state: record.state,
  };
}

function errorResponse(error: unknown): V1ControlResponse {
  if (error instanceof V1ControlAuthorizationError) {
    return {
      statusCode: error.code === "CONTROL_UNAUTHORIZED" ? 401 : 403,
      body: { status: "rejected", code: error.code },
    };
  }
  if (
    error instanceof TenantControlConflictError
    || error instanceof RouteProvisioningConflictError
    || error instanceof ReplicaTargetRouteBindingError
  ) {
    return { statusCode: 409, body: { status: "rejected", code: error.code } };
  }
  if (error instanceof ApiCredentialError) {
    if (new Set([
      "API_CREDENTIAL_IDEMPOTENCY_CONFLICT",
      "API_CREDENTIAL_IDEMPOTENCY_NOT_ACTIVE",
      "API_CREDENTIAL_ISSUANCE_CONFLICT",
    ]).has(error.code)) {
      return { statusCode: 409, body: { status: "rejected", code: error.code } };
    }
    return { statusCode: 422, body: { status: "rejected", code: error.code } };
  }
  if (error instanceof Error && /^[A-Z0-9_:-]+$/.test(error.message)) {
    return { statusCode: 422, body: { status: "rejected", code: error.message } };
  }
  return { statusCode: 500, body: { status: "failed", code: "INTERNAL_ERROR" } };
}

export class V1ControlApi {
  constructor(
    private readonly authorizer: V1ControlAuthorizer,
    private readonly tenants: V1TenantControl,
    private readonly routes: V1RouteControl,
    private readonly credentials: V1CredentialControl,
    private readonly replicaTargets?: V1ReplicaTargetControl,
  ) {}

  private async run(
    authorization: string | undefined,
    action: V1ControlAction,
    work: () => Promise<V1ControlResponse>,
  ): Promise<V1ControlResponse> {
    try {
      await this.authorizer.authorize({ authorization, action });
      return await work();
    } catch (error) {
      return errorResponse(error);
    }
  }

  registerTenant(authorization: string | undefined, body: unknown): Promise<V1ControlResponse> {
    return this.run(authorization, "tenant:provision", async () => {
      const input = bodyRecord(body);
      const record = await this.tenants.registerTenant(required(input.tenant_id, "TENANT_ID_REQUIRED"));
      return { statusCode: 201, body: tenantBody(record) };
    });
  }

  activateTenant(authorization: string | undefined, tenantId: unknown): Promise<V1ControlResponse> {
    return this.run(authorization, "tenant:provision", async () => {
      const record = await this.tenants.activateTenant(required(tenantId, "TENANT_ID_REQUIRED"));
      return { statusCode: 200, body: tenantBody(record) };
    });
  }

  registerNamespace(authorization: string | undefined, body: unknown): Promise<V1ControlResponse> {
    return this.run(authorization, "namespace:provision", async () => {
      const input = bodyRecord(body);
      const record = await this.tenants.registerNamespace({
        tenantId: required(input.tenant_id, "TENANT_ID_REQUIRED"),
        namespaceId: required(input.namespace_id, "NAMESPACE_ID_REQUIRED"),
      });
      return { statusCode: 201, body: namespaceBody(record) };
    });
  }

  activateNamespace(authorization: string | undefined, body: unknown): Promise<V1ControlResponse> {
    return this.run(authorization, "namespace:provision", async () => {
      const input = bodyRecord(body);
      const record = await this.tenants.activateNamespace({
        tenantId: required(input.tenant_id, "TENANT_ID_REQUIRED"),
        namespaceId: required(input.namespace_id, "NAMESPACE_ID_REQUIRED"),
      });
      return { statusCode: 200, body: namespaceBody(record) };
    });
  }

  registerEntitlement(authorization: string | undefined, body: unknown): Promise<V1ControlResponse> {
    return this.run(authorization, "entitlement:provision", async () => {
      const input = bodyRecord(body);
      const record = await this.tenants.registerEntitlement({
        tenantId: required(input.tenant_id, "TENANT_ID_REQUIRED"),
        namespaceId: required(input.namespace_id, "NAMESPACE_ID_REQUIRED"),
        capability: required(input.capability, "ENTITLEMENT_CAPABILITY_REQUIRED"),
        entitlementId: optional(input.entitlement_id, "ENTITLEMENT_ID_REQUIRED"),
      });
      return { statusCode: 201, body: entitlementBody(record) };
    });
  }

  activateEntitlement(authorization: string | undefined, entitlementId: unknown): Promise<V1ControlResponse> {
    return this.run(authorization, "entitlement:provision", async () => {
      const record = await this.tenants.activateEntitlement(required(entitlementId, "ENTITLEMENT_ID_REQUIRED"));
      return { statusCode: 200, body: entitlementBody(record) };
    });
  }

  registerRoute(authorization: string | undefined, body: unknown): Promise<V1ControlResponse> {
    return this.run(authorization, "route:provision", async () => {
      const input = bodyRecord(body);
      const record = await this.routes.registerRoute({
        tenantId: required(input.tenant_id, "TENANT_ID_REQUIRED"),
        namespaceId: required(input.namespace_id, "NAMESPACE_ID_REQUIRED"),
        routeKey: required(input.route_key, "ROUTE_KEY_REQUIRED"),
        poolKey: required(input.pool_key, "POOL_KEY_REQUIRED"),
        routeId: optional(input.route_id, "ROUTE_ID_REQUIRED"),
      });
      return { statusCode: 201, body: routeBody(record) };
    });
  }

  activateRoute(authorization: string | undefined, routeId: unknown): Promise<V1ControlResponse> {
    return this.run(authorization, "route:provision", async () => {
      const record = await this.routes.activateRoute(required(routeId, "ROUTE_ID_REQUIRED"));
      return { statusCode: 200, body: routeBody(record) };
    });
  }

  registerReplicaTarget(authorization: string | undefined, body: unknown): Promise<V1ControlResponse> {
    return this.run(authorization, "replica-target:provision", async () => {
      if (!this.replicaTargets) throw new Error("REPLICA_TARGET_CONTROL_UNAVAILABLE");
      const input = bodyRecord(body);
      const record = await this.replicaTargets.register({
        tenantId: required(input.tenant_id, "TENANT_ID_REQUIRED"),
        namespaceId: required(input.namespace_id, "NAMESPACE_ID_REQUIRED"),
        primaryRouteKey: required(input.primary_route_key, "PRIMARY_ROUTE_KEY_REQUIRED"),
        targetClass: required(input.target_class, "REPLICA_TARGET_CLASS_REQUIRED"),
        targetRouteKey: required(input.target_route_key, "REPLICA_TARGET_ROUTE_KEY_REQUIRED"),
      });
      return { statusCode: 201, body: replicaTargetBody(record) };
    });
  }

  issueCredential(
    authorization: string | undefined,
    idempotencyKey: string | undefined,
    body: unknown,
  ): Promise<V1ControlResponse> {
    return this.run(authorization, "credential:issue", async () => {
      const input = bodyRecord(body);
      const issued = await this.credentials.issue({
        tenantId: required(input.tenant_id, "TENANT_ID_REQUIRED"),
        namespaceId: required(input.namespace_id, "NAMESPACE_ID_REQUIRED"),
        scopes: scopeList(input.scopes),
        idempotencyKey: required(idempotencyKey, "IDEMPOTENCY_KEY_REQUIRED"),
      });
      return {
        statusCode: issued.replayed ? 200 : 201,
        body: {
          token: issued.token,
          credential: credentialBody(issued.credential),
          replayed: issued.replayed,
        },
      };
    });
  }

  revokeCredential(authorization: string | undefined, credentialId: unknown): Promise<V1ControlResponse> {
    return this.run(authorization, "credential:revoke", async () => {
      const id = required(credentialId, "API_CREDENTIAL_ID_REQUIRED");
      await this.credentials.revoke(id);
      return { statusCode: 200, body: { credential_id: id, state: "REVOKED" } };
    });
  }
}

export function createV1ControlRouter(api: V1ControlApi): Router {
  const router = Router();
  const auth = (value: string | undefined) => value;
  router.post("/control/tenants", async (req, res) => {
    const result = await api.registerTenant(auth(req.header("authorization") ?? undefined), req.body);
    res.status(result.statusCode).json(result.body);
  });
  router.post("/control/tenants/:tenantId/activate", async (req, res) => {
    const result = await api.activateTenant(auth(req.header("authorization") ?? undefined), req.params.tenantId);
    res.status(result.statusCode).json(result.body);
  });
  router.post("/control/namespaces", async (req, res) => {
    const result = await api.registerNamespace(auth(req.header("authorization") ?? undefined), req.body);
    res.status(result.statusCode).json(result.body);
  });
  router.post("/control/namespaces/activate", async (req, res) => {
    const result = await api.activateNamespace(auth(req.header("authorization") ?? undefined), req.body);
    res.status(result.statusCode).json(result.body);
  });
  router.post("/control/entitlements", async (req, res) => {
    const result = await api.registerEntitlement(auth(req.header("authorization") ?? undefined), req.body);
    res.status(result.statusCode).json(result.body);
  });
  router.post("/control/entitlements/:entitlementId/activate", async (req, res) => {
    const result = await api.activateEntitlement(auth(req.header("authorization") ?? undefined), req.params.entitlementId);
    res.status(result.statusCode).json(result.body);
  });
  router.post("/control/routes", async (req, res) => {
    const result = await api.registerRoute(auth(req.header("authorization") ?? undefined), req.body);
    res.status(result.statusCode).json(result.body);
  });
  router.post("/control/routes/:routeId/activate", async (req, res) => {
    const result = await api.activateRoute(auth(req.header("authorization") ?? undefined), req.params.routeId);
    res.status(result.statusCode).json(result.body);
  });
  router.post("/control/replica-targets", async (req, res) => {
    const result = await api.registerReplicaTarget(auth(req.header("authorization") ?? undefined), req.body);
    res.status(result.statusCode).json(result.body);
  });
  router.post("/control/credentials", async (req, res) => {
    const result = await api.issueCredential(
      auth(req.header("authorization") ?? undefined),
      req.header("idempotency-key") ?? undefined,
      req.body,
    );
    res.status(result.statusCode).json(result.body);
  });
  router.post("/control/credentials/:credentialId/revoke", async (req, res) => {
    const result = await api.revokeCredential(auth(req.header("authorization") ?? undefined), req.params.credentialId);
    res.status(result.statusCode).json(result.body);
  });
  return router;
}
