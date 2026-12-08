import test from "node:test";
import { IdempotencyConflictError } from "../control/operation-ledger";
import assert from "node:assert/strict";
import { VNextRuntimeGateError } from "../runtime/vnext-runtime";
import { VNextObjectReadCoordinatorError } from "../runtime/vnext-object-read-coordinator";
import { VNextReplicaReadError } from "../runtime/vnext-resilient-object-reader";
import { ApiCredentialError, ApiCredentialPrincipal } from "../providers/api-credential-service";
import {
  V1ObjectApi,
  V1ObjectApiError,
  V1ObjectCredentialAuthenticator,
  V1ObjectDeleteResult,
  V1ObjectReadResult,
  V1ObjectRecordResult,
  V1ObjectRuntime,
  V1ObjectWriteResult,
} from "./v1-objects";

const objectId = "11111111-1111-4111-8111-111111111111";
const principal: ApiCredentialPrincipal = {
  credentialId: "22222222-2222-4222-8222-222222222222",
  tenantId: "tenant-a",
  namespaceId: "objects",
  scopes: ["object:read", "object:write"],
};

class FakeCredentials implements V1ObjectCredentialAuthenticator {
  requiredScopes: Array<string | undefined> = [];
  constructor(private readonly result: ApiCredentialPrincipal | Error = principal) {}
  async authenticate(_token: string, requiredScope?: string): Promise<ApiCredentialPrincipal> {
    this.requiredScopes.push(requiredScope);
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }
}

class FakeRuntime implements V1ObjectRuntime {
  registerInput?: Parameters<V1ObjectRuntime["register"]>[0];
  writeInput?: Parameters<V1ObjectRuntime["write"]>[0];
  readInput?: Parameters<V1ObjectRuntime["read"]>[0];
  removeInput?: Parameters<V1ObjectRuntime["remove"]>[0];

  registerResult: V1ObjectRecordResult = {
    objectId,
    state: "STAGING",
    currentVersion: 0,
    duplicate: false,
  };
  writeResult: V1ObjectWriteResult = {
    status: "committed",
    objectId,
    version: 1,
    logicalBytes: 3,
    sha256: "a".repeat(64),
    duplicate: false,
  };
  readResult: V1ObjectReadResult = {
    objectId,
    version: 1,
    logicalBytes: 3,
    sha256: "a".repeat(64),
    bytes: Buffer.from("abc"),
  };
  removeResult: V1ObjectDeleteResult = {
    status: "deleted",
    objectId,
    duplicate: false,
  };
  error?: Error;

  async register(input: Parameters<V1ObjectRuntime["register"]>[0]): Promise<V1ObjectRecordResult> {
    this.registerInput = input;
    if (this.error) throw this.error;
    return this.registerResult;
  }
  async write(input: Parameters<V1ObjectRuntime["write"]>[0]): Promise<V1ObjectWriteResult> {
    this.writeInput = input;
    if (this.error) throw this.error;
    return this.writeResult;
  }
  async read(input: Parameters<V1ObjectRuntime["read"]>[0]): Promise<V1ObjectReadResult> {
    this.readInput = input;
    if (this.error) throw this.error;
    return this.readResult;
  }
  async remove(input: Parameters<V1ObjectRuntime["remove"]>[0]): Promise<V1ObjectDeleteResult> {
    this.removeInput = input;
    if (this.error) throw this.error;
    return this.removeResult;
  }
}

function auth() {
  return "Bearer token";
}

test("object registration binds tenant/namespace to credential principal", async () => {
  const credentials = new FakeCredentials();
  const runtime = new FakeRuntime();
  const response = await new V1ObjectApi(credentials, runtime, 1024).register({
    authorization: auth(),
    idempotencyKey: "idem-register",
    body: { object_key: "folder/a.bin" },
  });
  assert.equal(response.statusCode, 201);
  assert.equal(credentials.requiredScopes[0], "object:write");
  assert.deepEqual(runtime.registerInput, {
    tenantId: "tenant-a",
    namespaceId: "objects",
    objectKey: "folder/a.bin",
    idempotencyKey: "idem-register",
  });
  assert.equal((response.body as Record<string, unknown>).object_id, objectId);
});

test("caller cannot override credential-bound object identity", async () => {
  const runtime = new FakeRuntime();
  const response = await new V1ObjectApi(new FakeCredentials(), runtime, 1024).register({
    authorization: auth(),
    idempotencyKey: "idem-register",
    body: { object_key: "a", tenant_id: "other" },
  });
  assert.equal(response.statusCode, 422);
  assert.equal((response.body as Record<string, unknown>).code, "CALLER_IDENTITY_OVERRIDE_FORBIDDEN");
  assert.equal(runtime.registerInput, undefined);
});

test("binary write enforces configured size and never exposes Telegram locator", async () => {
  const credentials = new FakeCredentials();
  const runtime = new FakeRuntime();
  runtime.writeResult = {
    ...runtime.writeResult,
    chatId: "-1001",
    messageId: 77,
  } as V1ObjectWriteResult;
  const api = new V1ObjectApi(credentials, runtime, 3);
  const response = await api.write({
    authorization: auth(),
    idempotencyKey: "idem-write",
    objectId,
    contentType: "application/octet-stream",
    body: Buffer.from("abc"),
  });
  assert.equal(response.statusCode, 201);
  assert.equal(credentials.requiredScopes[0], "object:write");
  assert.equal(runtime.writeInput?.tenantId, "tenant-a");
  assert.equal(runtime.writeInput?.bytes.toString(), "abc");
  const body = response.body as Record<string, unknown>;
  assert.equal("chatId" in body, false);
  assert.equal("messageId" in body, false);
  assert.equal("chat_id" in body, false);

  const tooLarge = await api.write({
    authorization: auth(),
    idempotencyKey: "idem-large",
    objectId,
    body: Buffer.from("abcd"),
  });
  assert.equal(tooLarge.statusCode, 413);
  assert.equal((tooLarge.body as Record<string, unknown>).code, "OBJECT_TOO_LARGE");
});

test("read supports single byte ranges and returns payload without physical locator metadata", async () => {
  const credentials = new FakeCredentials();
  const runtime = new FakeRuntime();
  runtime.readResult = {
    ...runtime.readResult,
    logicalBytes: 10,
    bytes: Buffer.from("bcd"),
    contentType: "application/octet-stream",
    range: { start: 1, end: 3, total: 10 },
  };
  const response = await new V1ObjectApi(credentials, runtime, 1024).read({
    authorization: auth(),
    objectId,
    range: "bytes=1-3",
  });
  assert.equal(response.statusCode, 206);
  assert.equal(credentials.requiredScopes[0], "object:read");
  assert.deepEqual(runtime.readInput?.range, { start: 1, end: 3 });
  assert.equal(response.headers?.["content-range"], "bytes 1-3/10");
  assert.equal(response.headers?.["x-tgs-object-id"], objectId);
  assert.equal(Buffer.isBuffer(response.body), true);
  assert.equal((response.body as Buffer).toString(), "bcd");
});

test("invalid range is rejected before runtime read", async () => {
  const runtime = new FakeRuntime();
  const response = await new V1ObjectApi(new FakeCredentials(), runtime, 1024).read({
    authorization: auth(),
    objectId,
    range: "bytes=9-1",
  });
  assert.equal(response.statusCode, 416);
  assert.equal(runtime.readInput, undefined);
});

test("delete is idempotency-key protected and credential scoped", async () => {
  const credentials = new FakeCredentials();
  const runtime = new FakeRuntime();
  runtime.removeResult = { status: "accepted", objectId, duplicate: true };
  const response = await new V1ObjectApi(credentials, runtime, 1024).remove({
    authorization: auth(),
    idempotencyKey: "idem-delete",
    objectId,
  });
  assert.equal(response.statusCode, 202);
  assert.equal(credentials.requiredScopes[0], "object:write");
  assert.equal(runtime.removeInput?.idempotencyKey, "idem-delete");
});

test("authorization failures and runtime backpressure map without secret leakage", async () => {
  const runtime = new FakeRuntime();
  const unauthorized = await new V1ObjectApi(
    new FakeCredentials(new ApiCredentialError("API_CREDENTIAL_TOKEN_INVALID")),
    runtime,
    1024,
  ).read({ authorization: auth(), objectId });
  assert.equal(unauthorized.statusCode, 401);
  assert.equal((unauthorized.body as Record<string, unknown>).code, "API_CREDENTIAL_UNAUTHORIZED");

  const forbidden = await new V1ObjectApi(
    new FakeCredentials(new ApiCredentialError("API_CREDENTIAL_SCOPE_FORBIDDEN")),
    runtime,
    1024,
  ).read({ authorization: auth(), objectId });
  assert.equal(forbidden.statusCode, 403);

  runtime.error = new V1ObjectApiError("OBJECT_BACKPRESSURE", 429, 2500);
  const retry = await new V1ObjectApi(new FakeCredentials(), runtime, 1024).write({
    authorization: auth(),
    idempotencyKey: "idem-retry",
    objectId,
    body: Buffer.from("abc"),
  });
  assert.equal(retry.statusCode, 429);
  assert.equal(retry.headers?.["retry-after"], "3");
  assert.equal((retry.body as Record<string, unknown>).retry_after_ms, 2500);
});

 test("actual runtime errors preserve HTTP contract and hide physical failure details", async () => {
  const runtime = new FakeRuntime();
  const api = new V1ObjectApi(new FakeCredentials(), runtime, 1024);
  const cases: Array<[Error, number, string]> = [
    [new VNextRuntimeGateError("VNEXT_RUNTIME_DISABLED"), 503, "VNEXT_RUNTIME_DISABLED"],
    [new VNextObjectReadCoordinatorError("OBJECT_NOT_FOUND"), 404, "OBJECT_NOT_FOUND"],
    [new VNextObjectReadCoordinatorError("OBJECT_RANGE_NOT_SATISFIABLE"), 416, "OBJECT_RANGE_NOT_SATISFIABLE"],
    [new VNextReplicaReadError("OBJECT_REPLICA_UNAVAILABLE"), 503, "OBJECT_READ_UNAVAILABLE"],
  ];
  for (const [error, status, code] of cases) {
    runtime.error = error;
    const response = await api.read({ authorization: auth(), objectId });
    assert.equal(response.statusCode, status);
    assert.equal((response.body as Record<string, unknown>).code, code);
  }
});

test("write idempotency payload conflicts are explicit 409 rather than internal failure", async () => {
  const runtime = new FakeRuntime();
  runtime.error = new IdempotencyConflictError();
  const response = await new V1ObjectApi(new FakeCredentials(), runtime, 1024).write({
    authorization: auth(), objectId, idempotencyKey: "idem-write", body: Buffer.from("abc"),
  });
  assert.equal(response.statusCode, 409);
  assert.equal((response.body as Record<string, unknown>).code, "IDEMPOTENCY_CONFLICT");
});
