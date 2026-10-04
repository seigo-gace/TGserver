import test from "node:test";
import assert from "node:assert/strict";
import { ActiveRouteBinding } from "../registry/postgres-routing-registry";
import { PostgresVNextRouteResolver, VNextRouteNotFoundError } from "./postgres-route-resolver";

const binding: ActiveRouteBinding = {
  routeId: "route-1",
  poolId: "pool-1",
  poolKey: "event-hot",
  storageClass: "EVENT",
  groupId: "group-1",
  shardKey: "shard-01",
  providerId: "hosted",
  botSlotId: "bot-a",
  chatId: "-1001",
  messageThreadId: 77,
  generation: 3,
};

test("resolver hides public placement while retaining internal route/group/generation for dispatch", async () => {
  const calls: unknown[][] = [];
  const resolver = new PostgresVNextRouteResolver({
    async resolveActive(...args: [string, string, string]) {
      calls.push(args);
      return binding;
    },
  } as never);
  const result = await resolver.resolve({
    tenantId: "tenant-a",
    namespaceId: "logs",
    routeKey: "route-x",
  });
  assert.deepEqual(calls, [["tenant-a", "logs", "route-x"]]);
  assert.deepEqual(result, {
    routeId: "route-1",
    groupId: "group-1",
    generation: 3,
    chatId: "-1001",
    topicId: 77,
    topicName: "route-x#g3",
  });
});

test("resolver fails closed when durable registry has no active binding", async () => {
  const resolver = new PostgresVNextRouteResolver({
    async resolveActive() { return null; },
  } as never);
  await assert.rejects(
    () => resolver.resolve({ tenantId: "tenant-a", namespaceId: "logs", routeKey: "missing" }),
    (error: unknown) => error instanceof VNextRouteNotFoundError
      && error.code === "VNEXT_ROUTE_NOT_ACTIVE",
  );
});
