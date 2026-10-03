import {
  V1AdminApi,
  V1AdminAuthorizer,
  V1BootstrapControl,
  V1TopicProvisionControl,
} from "../api/v1-admin";
import {
  V1ControlApi,
  V1ControlAuthorizer,
  V1CredentialControl,
  V1ReplicaTargetControl,
  V1RouteControl,
  V1TenantControl,
} from "../api/v1-control";
import {
  V1CredentialAuthenticator,
  V1EventApi,
} from "../api/v1-events";
import {
  V1ObjectApi,
  V1ObjectCredentialAuthenticator,
} from "../api/v1-objects";
import {
  V1CapabilitySource,
  V1OperationalApi,
} from "../api/v1-operational";
import { V1ApiBundle } from "../api/v1-router";
import {
  V1EventSearchApi,
  V1SearchCredentialAuthenticator,
} from "../api/v1-search";
import { VNextEventSearchReader } from "../ingest/vnext-search";
import { GatedVNextRuntime } from "./vnext-runtime";

export type VNextApiCredentialRuntime =
  & V1CredentialAuthenticator
  & V1ObjectCredentialAuthenticator
  & V1SearchCredentialAuthenticator
  & V1CredentialControl;

export type VNextApiCompositionInput = {
  runtime: GatedVNextRuntime;
  credentials: VNextApiCredentialRuntime;
  search: VNextEventSearchReader;
  controlAuthorizer: V1ControlAuthorizer;
  adminAuthorizer: V1AdminAuthorizer;
  bootstrapControl: V1BootstrapControl;
  topicControl?: V1TopicProvisionControl;
  tenantControl: V1TenantControl;
  routeControl: V1RouteControl;
  replicaTargetControl?: V1ReplicaTargetControl;
  capabilities: V1CapabilitySource;
  maxObjectBytes: number;
  maxSearchLimit: number;
};

/**
 * Composes the canonical v1 API objects from already-created runtime services.
 *
 * This function owns no secrets, sockets, database pools, or Express listening
 * side effects. In particular, Event and Object APIs both receive the same
 * GatedVNextRuntime, so a mounted router cannot bypass the default-OFF runtime
 * gate by calling the raw Object runtime directly. Bootstrap remains
 * registration-only; topic provisioning is a separate explicit admin action.
 */
export function composeVNextApiBundle(input: VNextApiCompositionInput): V1ApiBundle {
  return {
    events: new V1EventApi(input.credentials, input.runtime),
    objects: new V1ObjectApi(input.credentials, input.runtime, input.maxObjectBytes),
    search: new V1EventSearchApi(input.credentials, input.search, input.maxSearchLimit),
    control: new V1ControlApi(
      input.controlAuthorizer,
      input.tenantControl,
      input.routeControl,
      input.credentials,
      input.replicaTargetControl,
    ),
    admin: new V1AdminApi(input.adminAuthorizer, input.bootstrapControl, input.topicControl),
    operational: new V1OperationalApi(input.runtime, input.capabilities),
    maxObjectBytes: input.maxObjectBytes,
  };
}
