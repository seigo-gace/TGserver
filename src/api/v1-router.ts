import { Router } from "express";
import {
  createV1AdminRouter,
  V1AdminApi,
} from "./v1-admin";
import {
  createV1ControlRouter,
  V1ControlApi,
} from "./v1-control";
import {
  createV1EventRouter,
  V1EventApi,
} from "./v1-events";
import {
  createV1ObjectRouter,
  V1ObjectApi,
} from "./v1-objects";
import {
  createV1OperationalRouter,
  V1OperationalApi,
} from "./v1-operational";
import {
  createV1EventSearchRouter,
  V1EventSearchApi,
} from "./v1-search";
import { VNextRuntimeGate } from "../runtime/vnext-runtime";

export type V1ApiBundle = {
  events: V1EventApi;
  objects: V1ObjectApi;
  search: V1EventSearchApi;
  control: V1ControlApi;
  admin: V1AdminApi;
  operational: V1OperationalApi;
  maxObjectBytes: number;
};

export interface V1MountTarget {
  use(path: string, router: Router): unknown;
}

export type V1MountResult = {
  mounted: boolean;
  path?: "/v1";
};

/** Builds the canonical v1 HTTP surface from already-composed services. */
export function createV1Router(bundle: V1ApiBundle): Router {
  const router = Router();
  router.use(createV1OperationalRouter(bundle.operational));
  router.use(createV1EventRouter(bundle.events));
  router.use(createV1EventSearchRouter(bundle.search));
  router.use(createV1ObjectRouter(bundle.objects, bundle.maxObjectBytes));
  router.use(createV1ControlRouter(bundle.control));
  router.use(createV1AdminRouter(bundle.admin));
  return router;
}

/**
 * Guarded HTTP mounting boundary.
 *
 * Disabled mode is intentionally side-effect free: the bundle factory is not
 * called and `/v1` is not mounted. This keeps Legacy HTTP behavior unchanged
 * until the explicit isolated vNext runtime gate is enabled by configuration.
 */
export function mountV1Router(
  target: V1MountTarget,
  gate: VNextRuntimeGate,
  bundleFactory: () => V1ApiBundle,
): V1MountResult {
  if (!gate.enabled) return { mounted: false };
  target.use("/v1", createV1Router(bundleFactory()));
  return { mounted: true, path: "/v1" };
}
