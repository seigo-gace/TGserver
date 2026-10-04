import test from "node:test";
import assert from "node:assert/strict";
import { Router } from "express";
import { V1AdminApi } from "./v1-admin";
import { V1ControlApi } from "./v1-control";
import { V1EventApi } from "./v1-events";
import { V1ObjectApi } from "./v1-objects";
import { V1OperationalApi } from "./v1-operational";
import { V1EventSearchApi } from "./v1-search";
import {
  createV1Router,
  mountV1Router,
  V1ApiBundle,
} from "./v1-router";

function bundle(): V1ApiBundle {
  return {
    events: {} as V1EventApi,
    objects: {} as V1ObjectApi,
    search: {} as V1EventSearchApi,
    control: {} as V1ControlApi,
    admin: {} as V1AdminApi,
    operational: {} as V1OperationalApi,
    maxObjectBytes: 1024,
  };
}

test("canonical v1 router composes data, control, admin and operational routers without mounting production", () => {
  const router = createV1Router(bundle());
  assert.equal(typeof router, "function");
});

test("disabled runtime gate does not construct bundle or mount /v1", () => {
  let factoryCalls = 0;
  const mounts: Array<{ path: string; router: Router }> = [];
  const result = mountV1Router(
    {
      use(path, router) {
        mounts.push({ path, router });
      },
    },
    { enabled: false, profile: "disabled" },
    () => {
      factoryCalls++;
      return bundle();
    },
  );
  assert.deepEqual(result, { mounted: false });
  assert.equal(factoryCalls, 0);
  assert.deepEqual(mounts, []);
});

test("isolated enabled gate mounts exactly one canonical /v1 surface", () => {
  let factoryCalls = 0;
  const mounts: Array<{ path: string; router: Router }> = [];
  const result = mountV1Router(
    {
      use(path, router) {
        mounts.push({ path, router });
      },
    },
    { enabled: true, profile: "isolated" },
    () => {
      factoryCalls++;
      return bundle();
    },
  );
  assert.deepEqual(result, { mounted: true, path: "/v1" });
  assert.equal(factoryCalls, 1);
  assert.equal(mounts.length, 1);
  assert.equal(mounts[0].path, "/v1");
  assert.equal(typeof mounts[0].router, "function");
});
