import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryOperationLedger } from "../control/operation-ledger";
import { VNextEventEntry } from "./vnext-event";
import {
  EventCommitContext,
  EventCommitter,
  EventIndexWriter,
  ProviderDeliveryError,
  VNextIngestCoordinator,
  VNextRouteResolver,
  VNextRoutingDestination,
} from "./vnext-pipeline";

const entry: VNextEventEntry = {
  severity: "info",
  message: "vNext correctness test",
  timestamp: "2026-10-02T08:00:00.000Z",
};

const destination: VNextRoutingDestination = {
  routeId: "route-1",
  groupId: "group-1",
  generation: 2,
  chatId: "-100900",
  topicId: 42,
  topicName: "route-x#g2",
};

const locator = {
  providerId: "hosted",
  botSlotId: "bot-a",
  chatId: destination.chatId,
  messageThreadId: destination.topicId,
  messageId: 12345,
};

function routeResolver(scopes: Array<Record<string, string>> = []): VNextRouteResolver {
  return {
    resolve(scope) {
      scopes.push(scope);
      return destination;
    },
  };
}

function input(idempotencyKey: string) {
  return {
    tenantId: "tenant-a",
    namespaceId: "logs",
    routeKey: "route-x",
    operationClass: "EVENT_NORMAL" as const,
    idempotencyKey,
    entry,
  };
}

test("vNext ingest resolves generic route, passes scheduler context and commits Telegram before derived index", async () => {
  const ledger = new InMemoryOperationLedger();
  const order: string[] = [];
  const scopes: Array<Record<string, string>> = [];
  const contexts: EventCommitContext[] = [];
  const committer: EventCommitter = {
    async commit(_entry, _destination, context) {
      contexts.push(context);
      order.push("telegram");
      return { locator };
    },
  };
  const indexer: EventIndexWriter = {
    async add(document) {
      order.push("index");
      assert.equal(document.tenant_id, "tenant-a");
      assert.equal(document.namespace_id, "logs");
      assert.equal(document.route_key, "route-x");
      assert.equal("project_id" in document, false);
      assert.equal("telegram_message_id" in document, false);
      assert.equal("chat_id" in document, false);
    },
  };
  const coordinator = new VNextIngestCoordinator(
    ledger,
    routeResolver(scopes),
    committer,
    indexer,
  );

  const result = await coordinator.ingest(input("telegram-first"));
  assert.equal(result.status, "committed");
  assert.deepEqual(order, ["telegram", "index"]);
  assert.deepEqual(scopes, [{
    tenantId: "tenant-a",
    namespaceId: "logs",
    routeKey: "route-x",
  }]);
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].tenantId, "tenant-a");
  assert.equal(contexts[0].namespaceId, "logs");
  assert.equal(contexts[0].routeKey, "route-x");
  assert.equal(contexts[0].operationClass, "EVENT_NORMAL");

  const operation = await ledger.get(result.operationId);
  assert.equal(operation?.state, "COMPLETED");
  assert.equal(operation?.locator?.messageId, locator.messageId);
});

test("route key and operation class participate in idempotency payload identity", async () => {
  const ledger = new InMemoryOperationLedger();
  const coordinator = new VNextIngestCoordinator(
    ledger,
    routeResolver(),
    { async commit() { return { locator }; } },
    { async add() {} },
  );
  await coordinator.ingest(input("route-hash"));
  await assert.rejects(
    () => coordinator.ingest({ ...input("route-hash"), routeKey: "route-y" }),
    (error: unknown) => error instanceof Error && error.name === "IdempotencyConflictError",
  );
  await assert.rejects(
    () => coordinator.ingest({ ...input("route-hash"), operationClass: "EVENT_HIGH" }),
    (error: unknown) => error instanceof Error && error.name === "IdempotencyConflictError",
  );
});

test("index failure never resends an already committed Telegram event", async () => {
  const ledger = new InMemoryOperationLedger();
  let commitCalls = 0;
  let indexCalls = 0;
  const committer: EventCommitter = {
    async commit() {
      commitCalls += 1;
      return { locator };
    },
  };
  const indexer: EventIndexWriter = {
    async add() {
      indexCalls += 1;
      if (indexCalls === 1) throw new Error("MEILI_UNAVAILABLE");
    },
  };
  const coordinator = new VNextIngestCoordinator(
    ledger,
    routeResolver(),
    committer,
    indexer,
  );

  const first = await coordinator.ingest(input("index-retry"));
  assert.equal(first.status, "committed_index_pending");
  assert.equal(commitCalls, 1);

  const second = await coordinator.ingest(input("index-retry"));
  assert.equal(second.status, "committed");
  assert.equal(commitCalls, 1);
  assert.equal(indexCalls, 2);
  if (second.status === "committed") assert.equal(second.duplicate, true);
});

test("ambiguous provider acknowledgement is not blindly retried", async () => {
  const ledger = new InMemoryOperationLedger();
  let commitCalls = 0;
  const committer: EventCommitter = {
    async commit() {
      commitCalls += 1;
      throw new Error("socket closed after request write");
    },
  };
  const indexer: EventIndexWriter = {
    async add() {
      throw new Error("index must not run");
    },
  };
  const coordinator = new VNextIngestCoordinator(
    ledger,
    routeResolver(),
    committer,
    indexer,
  );

  const first = await coordinator.ingest(input("ambiguous"));
  assert.equal(first.status, "reconciliation_required");
  assert.equal(first.code, "AMBIGUOUS_PROVIDER_ACK");

  const second = await coordinator.ingest(input("ambiguous"));
  assert.equal(second.status, "reconciliation_required");
  assert.equal(commitCalls, 1);

  const operation = await ledger.get(first.operationId);
  assert.equal(operation?.state, "AMBIGUOUS_PROVIDER_ACK");
});

test("definite non-commit can be retried and preserves transient retry-after for the caller", async () => {
  const ledger = new InMemoryOperationLedger();
  let commitCalls = 0;
  let indexCalls = 0;
  const committer: EventCommitter = {
    async commit() {
      commitCalls += 1;
      if (commitCalls === 1) {
        throw new ProviderDeliveryError(
          "PROVIDER_REJECTED",
          "NOT_COMMITTED",
          "PROVIDER_REJECTED",
          250,
        );
      }
      return { locator };
    },
  };
  const indexer: EventIndexWriter = {
    async add() {
      indexCalls += 1;
    },
  };
  const coordinator = new VNextIngestCoordinator(
    ledger,
    routeResolver(),
    committer,
    indexer,
  );

  const first = await coordinator.ingest(input("safe-retry"));
  assert.equal(first.status, "retryable_failure");
  assert.equal(first.code, "PROVIDER_REJECTED");
  if (first.status === "retryable_failure") assert.equal(first.retryAfterMs, 250);

  const second = await coordinator.ingest(input("safe-retry"));
  assert.equal(second.status, "committed");
  assert.equal(commitCalls, 2);
  assert.equal(indexCalls, 1);

  const operation = await ledger.get(second.operationId);
  assert.equal(operation?.state, "COMPLETED");
  assert.equal(operation?.attemptCount, 2);
});
