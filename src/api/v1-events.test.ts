import test from "node:test";
import assert from "node:assert/strict";
import { ApiCredentialError, ApiCredentialPrincipal } from "../providers/api-credential-service";
import { VNextIngestInput, VNextIngestResult } from "../ingest/vnext-pipeline";
import {
  V1CredentialAuthenticator,
  V1EventApi,
  V1EventRuntime,
} from "./v1-events";

const principal: ApiCredentialPrincipal = {
  credentialId: "11111111-1111-4111-8111-111111111111",
  tenantId: "tenant-a",
  namespaceId: "events",
  scopes: ["event:write"],
};

function request(body: Record<string, unknown> = {}) {
  return {
    authorization: "Bearer token",
    idempotencyKey: "idem-1",
    body: {
      route_key: "route-x",
      operation_class: "EVENT_NORMAL",
      event: {
        severity: "info",
        message: "hello",
        timestamp: "2026-10-03T00:00:00Z",
      },
      ...body,
    },
  };
}

class FakeCredentials implements V1CredentialAuthenticator {
  requiredScope?: string;
  constructor(private readonly result: ApiCredentialPrincipal | Error = principal) {}
  async authenticate(_token: string, requiredScope?: string): Promise<ApiCredentialPrincipal> {
    this.requiredScope = requiredScope;
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }
}

class FakeRuntime implements V1EventRuntime {
  input?: VNextIngestInput;
  constructor(private readonly result: VNextIngestResult) {}
  async ingest(input: VNextIngestInput): Promise<VNextIngestResult> {
    this.input = input;
    return this.result;
  }
}

const locator = {
  providerId: "hosted",
  botSlotId: "bot-a",
  chatId: "-1001",
  messageThreadId: 77,
  messageId: 901,
};

test("v1 events binds tenant/namespace to credential principal and never exposes Telegram locator", async () => {
  const credentials = new FakeCredentials();
  const runtime = new FakeRuntime({
    status: "committed",
    operationId: "op-1",
    hash: "hash-1",
    duplicate: false,
    locator,
  });
  const response = await new V1EventApi(credentials, runtime).submit(request());
  assert.equal(response.statusCode, 201);
  assert.equal(credentials.requiredScope, "event:write");
  assert.equal(runtime.input?.tenantId, "tenant-a");
  assert.equal(runtime.input?.namespaceId, "events");
  assert.equal(runtime.input?.routeKey, "route-x");
  assert.equal(runtime.input?.operationClass, "EVENT_NORMAL");
  assert.equal(runtime.input?.entry.message, "hello");
  assert.equal("locator" in response.body, false);
  assert.equal("chat_id" in response.body, false);
});

test("duplicate commit is idempotent HTTP 200", async () => {
  const response = await new V1EventApi(new FakeCredentials(), new FakeRuntime({
    status: "committed",
    operationId: "op-1",
    hash: "hash-1",
    duplicate: true,
    locator,
  })).submit(request());
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.duplicate, true);
});

test("caller cannot override credential-bound tenant or namespace", async () => {
  const runtime = new FakeRuntime({
    status: "committed",
    operationId: "op-1",
    hash: "hash-1",
    duplicate: false,
    locator,
  });
  const response = await new V1EventApi(new FakeCredentials(), runtime).submit(request({
    tenant_id: "other-tenant",
  }));
  assert.equal(response.statusCode, 422);
  assert.equal(response.body.code, "CALLER_IDENTITY_OVERRIDE_FORBIDDEN");
  assert.equal(runtime.input, undefined);
});

test("event endpoint rejects non-event scheduler classes and invalid event payloads", async () => {
  const api = new V1EventApi(new FakeCredentials(), new FakeRuntime({
    status: "reconciliation_required",
    operationId: "unused",
    hash: "unused",
    code: "AMBIGUOUS_PROVIDER_ACK",
  }));
  const wrongClass = await api.submit(request({ operation_class: "CONTROL" }));
  assert.equal(wrongClass.statusCode, 422);
  assert.equal(wrongClass.body.code, "EVENT_OPERATION_CLASS_INVALID");
  const wrongEvent = await api.submit(request({ event: { severity: "info", message: "", timestamp: "bad" } }));
  assert.equal(wrongEvent.statusCode, 422);
  assert.equal(wrongEvent.body.code, "EVENT_MESSAGE_REQUIRED");
});

test("authorization failures map to 401/403 without leaking verifier details", async () => {
  const runtime = new FakeRuntime({
    status: "reconciliation_required",
    operationId: "unused",
    hash: "unused",
    code: "AMBIGUOUS_PROVIDER_ACK",
  });
  const unauthorized = await new V1EventApi(
    new FakeCredentials(new ApiCredentialError("API_CREDENTIAL_TOKEN_INVALID")),
    runtime,
  ).submit(request());
  assert.equal(unauthorized.statusCode, 401);
  assert.equal(unauthorized.body.code, "API_CREDENTIAL_UNAUTHORIZED");
  const forbidden = await new V1EventApi(
    new FakeCredentials(new ApiCredentialError("API_CREDENTIAL_SCOPE_FORBIDDEN")),
    runtime,
  ).submit(request());
  assert.equal(forbidden.statusCode, 403);
  assert.equal(forbidden.body.code, "API_CREDENTIAL_SCOPE_FORBIDDEN");
});

test("retryable backpressure preserves Retry-After while reconciliation stays accepted", async () => {
  const retry = await new V1EventApi(new FakeCredentials(), new FakeRuntime({
    status: "retryable_failure",
    operationId: "op-2",
    hash: "hash-2",
    code: "SCHEDULER_BACKPRESSURE",
    retryAfterMs: 2500,
  })).submit(request());
  assert.equal(retry.statusCode, 429);
  assert.equal(retry.headers?.["retry-after"], "3");
  assert.equal(retry.body.retry_after_ms, 2500);

  const reconcile = await new V1EventApi(new FakeCredentials(), new FakeRuntime({
    status: "reconciliation_required",
    operationId: "op-3",
    hash: "hash-3",
    code: "AMBIGUOUS_PROVIDER_ACK",
  })).submit(request());
  assert.equal(reconcile.statusCode, 202);
  assert.equal(reconcile.body.status, "reconciliation_required");
});
