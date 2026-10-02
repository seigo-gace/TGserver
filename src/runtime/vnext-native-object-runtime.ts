import { PostgresVNextObjectStore } from "../storage/postgres-object-store";
import { PostgresObjectRouteBindingStore } from "../storage/postgres-object-route-binding-store";
import { VNextObjectWriteCoordinator } from "./vnext-object-write-coordinator";
import { VNextObjectReadCoordinator, VNextObjectReadRange } from "./vnext-object-read-coordinator";
import { VNextObjectDeleteCoordinator } from "./vnext-object-delete-coordinator";

export type VNextNativeObjectRegisterResult = {
  objectId: string;
  state: string;
  currentVersion: number;
  duplicate: boolean;
};

export interface VNextObjectRouteKeyResolver {
  resolve(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
    objectKey: string;
  }): string | Promise<string>;
}

type ObjectRegistry = Pick<PostgresVNextObjectStore, "registerObject">;
type RouteBindings = Pick<PostgresObjectRouteBindingStore, "bindWithStatus">;
type ObjectWriter = Pick<VNextObjectWriteCoordinator, "write">;
type ObjectReader = Pick<VNextObjectReadCoordinator, "read">;
type ObjectDeleter = Pick<VNextObjectDeleteCoordinator, "remove">;

export class VNextNativeObjectRuntimeError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "VNextNativeObjectRuntimeError";
  }
}

function required(value: string, code: string): string {
  const normalized = value.trim();
  if (!normalized) throw new VNextNativeObjectRuntimeError(code);
  return normalized;
}

/**
 * Transport-neutral Native Object runtime boundary.
 *
 * Public callers operate only on logical tenant/namespace/object identity.
 * Route selection is injected as a generic logical policy; this layer never
 * derives a physical Telegram Group/Topic/Bot from account/user identity.
 * Physical placement remains behind the durable Object→Route binding and the
 * write/read/delete coordinators.
 */
export class VNextNativeObjectRuntime {
  constructor(
    private readonly objects: ObjectRegistry,
    private readonly routeKeys: VNextObjectRouteKeyResolver,
    private readonly routeBindings: RouteBindings,
    private readonly writer: ObjectWriter,
    private readonly reader: ObjectReader,
    private readonly deleter: ObjectDeleter,
  ) {}

  async register(input: {
    tenantId: string;
    namespaceId: string;
    objectKey: string;
    idempotencyKey: string;
  }): Promise<VNextNativeObjectRegisterResult> {
    const tenantId = required(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = required(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const objectKey = required(input.objectKey, "OBJECT_KEY_REQUIRED");
    required(input.idempotencyKey, "IDEMPOTENCY_KEY_REQUIRED");

    const record = await this.objects.registerObject({ tenantId, namespaceId, objectKey });
    const routeKey = required(
      await this.routeKeys.resolve({
        tenantId,
        namespaceId,
        objectId: record.objectId,
        objectKey: record.objectKey,
      }),
      "OBJECT_ROUTE_KEY_REQUIRED",
    );
    const bound = await this.routeBindings.bindWithStatus({
      objectId: record.objectId,
      tenantId,
      namespaceId,
      routeKey,
    });
    return {
      objectId: record.objectId,
      state: record.state,
      currentVersion: record.currentVersion,
      duplicate: !bound.created,
    };
  }

  async write(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
    bytes: Buffer;
    contentType?: string;
    idempotencyKey: string;
  }) {
    return this.writer.write(input);
  }

  async read(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
    range?: VNextObjectReadRange;
  }) {
    return this.reader.read(input);
  }

  async remove(input: {
    tenantId: string;
    namespaceId: string;
    objectId: string;
    idempotencyKey: string;
  }) {
    return this.deleter.remove(input);
  }
}
