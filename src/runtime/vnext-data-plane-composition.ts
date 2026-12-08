import { VNextObjectCache } from "../cache/vnext-object-cache";
import {
  EventCommitter,
  EventIndexWriter,
  VNextIngestCoordinator,
} from "../ingest/vnext-pipeline";
import { ProviderPoolObjectUploadDispatcher } from "../providers/telegram/provider-pool-object-dispatcher";
import { PostgresVNextRouteResolver } from "../routing/postgres-route-resolver";
import {
  ObjectDeleteTransportResolver,
  VNextObjectDeleteCoordinator,
} from "./vnext-object-delete-coordinator";
import {
  VNextNativeObjectRuntime,
  VNextObjectRouteKeyResolver,
} from "./vnext-native-object-runtime";
import {
  ObjectLocatorTransportResolver,
  VNextObjectReadCoordinator,
} from "./vnext-object-read-coordinator";
import {
  VNextObjectWriteCoordinator,
  VNextObjectWritePolicy,
} from "./vnext-object-write-coordinator";
import { VNextReplicaObjectReader, VNextResilientObjectReader } from "./vnext-resilient-object-reader";
import { VNextPostgresDatabaseBundle } from "./vnext-postgres-database-bundle";

export type VNextDataPlaneCompositionInput = {
  database: VNextPostgresDatabaseBundle;
  eventCommitter: EventCommitter;
  eventIndexer: EventIndexWriter;
  objectUploadDispatcher: ProviderPoolObjectUploadDispatcher;
  objectReadTransports: ObjectLocatorTransportResolver;
  objectDeleteTransports: ObjectDeleteTransportResolver;
  objectRouteKeys: VNextObjectRouteKeyResolver;
  objectWritePolicy: VNextObjectWritePolicy;
  objectReadConcurrency: number;
  objectCache?: VNextObjectCache;
};

export type VNextDataPlaneComposition = {
  routeResolver: PostgresVNextRouteResolver;
  ingest: VNextIngestCoordinator;
  objectWriter: VNextObjectWriteCoordinator;
  objectReader: VNextObjectReadCoordinator;
  resilientObjectReader: VNextResilientObjectReader;
  objectDeleter: VNextObjectDeleteCoordinator;
  objects: VNextNativeObjectRuntime;
};

/**
 * Wires the transport-neutral vNext Data Plane around an already-created
 * PostgreSQL database bundle.
 *
 * Construction does not call PostgreSQL, Telegram, Meili, or any transport.
 * External provider/index/cache policy is injected explicitly, keeping actual
 * network I/O behind request/worker execution after the runtime gate starts.
 */
export function composeVNextDataPlane(
  input: VNextDataPlaneCompositionInput,
): VNextDataPlaneComposition {
  const routeResolver = new PostgresVNextRouteResolver(input.database.control.routingRegistry);
  const ingest = new VNextIngestCoordinator(
    input.database.control.operationLedger,
    routeResolver,
    input.eventCommitter,
    input.eventIndexer,
  );
  const objectWriter = new VNextObjectWriteCoordinator(
    input.database.control.operationLedger,
    routeResolver,
    input.database.objectRoutes,
    input.database.objects,
    input.database.objectIntents,
    input.objectUploadDispatcher,
    input.database.objectChunks,
    input.objectWritePolicy,
  );
  const objectReader = new VNextObjectReadCoordinator(
    input.database.objects,
    input.objectReadTransports,
    input.objectReadConcurrency,
    input.objectCache,
  );
  const resilientObjectReader = new VNextResilientObjectReader(
    objectReader,
    new VNextReplicaObjectReader(
      input.database.objects,
      input.database.replicaReads,
      input.objectReadTransports,
      input.objectReadConcurrency,
      input.database.replicas,
    ),
  );
  const objectDeleter = new VNextObjectDeleteCoordinator(
    input.database.control.operationLedger,
    input.database.objectDeleteLifecycle,
    input.database.objectIntents,
    input.database.objectDeletes,
    input.objectDeleteTransports,
  );
  const objects = new VNextNativeObjectRuntime(
    input.database.objects,
    input.objectRouteKeys,
    input.database.objectRoutes,
    objectWriter,
    resilientObjectReader,
    objectDeleter,
  );

  return {
    routeResolver,
    ingest,
    objectWriter,
    objectReader,
    resilientObjectReader,
    objectDeleter,
    objects,
  };
}
