import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  ApiCredentialError,
  ApiCredentialRecord,
  ApiCredentialService,
  ApiCredentialStore,
  PostgresApiCredentialStore,
} from "./api-credential-service";

class MemoryStore implements ApiCredentialStore {
  readonly records = new Map<string, ApiCredentialRecord & { secretVerifier: string }>();
  async create(input: {
    credentialId: string;
    tenantId: string;
    namespaceId: string;
    secretVerifier: string;
    scopes: string[];
  }): Promise<ApiCredentialRecord> {
    const record: ApiCredentialRecord & { secretVerifier: string } = {
      credentialId: input.credentialId,
      tenantId: input.tenantId,
      namespaceId: input.namespaceId,
      scopes: [...input.scopes],
      state: "ACTIVE",
      secretVerifier: input.secretVerifier,
    };
    this.records.set(input.credentialId, record);
    const { secretVerifier: _secretVerifier, ...publicRecord } = record;
    return publicRecord;
  }
  async getActive(credentialId: string): Promise<(ApiCredentialRecord & { secretVerifier: string }) | null> {
    const record = this.records.get(credentialId);
    return record?.state === "ACTIVE" ? { ...record, scopes: [...record.scopes] } : null;
  }
  async revoke(credentialId: string): Promise<void> {
    const record = this.records.get(credentialId);
    if (record) this.records.set(credentialId, { ...record, state: "REVOKED" });
  }
}

class ScriptedSql implements SqlExecutor {
  readonly calls: Array<{ text: string; params: readonly unknown[] }> = [];
  constructor(private readonly responses: Array<Array<Record<string, unknown>>>) {}
  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    this.calls.push({ text, params });
    const next = this.responses.shift();
    if (!next) throw new Error("UNEXPECTED_SQL_QUERY");
    return { rows: next as T[], rowCount: next.length };
  }
}

test("credential issue returns secret once while store receives only verifier", async () => {
  const store = new MemoryStore();
  const service = new ApiCredentialService(store, "server-side-pepper");
  const issued = await service.issue({
    tenantId: "tenant-a",
    namespaceId: "objects",
    scopes: ["object:read", "object:write", "object:read"],
  });
  assert.match(issued.token, /^tgs_v1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(issued.credential.scopes, ["object:read", "object:write"]);
  const stored = store.records.get(issued.credential.credentialId);
  assert.ok(stored);
  assert.match(stored.secretVerifier, /^[a-f0-9]{64}$/);
  assert.equal(issued.token.includes(stored.secretVerifier), false);
});

test("authenticate is constant-verifier based and enforces scope", async () => {
  const store = new MemoryStore();
  const service = new ApiCredentialService(store, "server-side-pepper");
  const issued = await service.issue({
    tenantId: "tenant-a",
    namespaceId: "objects",
    scopes: ["object:read"],
  });
  const principal = await service.authenticate(issued.token, "object:read");
  assert.equal(principal.tenantId, "tenant-a");
  assert.equal(principal.namespaceId, "objects");
  await assert.rejects(
    () => service.authenticate(issued.token, "object:write"),
    (error: unknown) => error instanceof ApiCredentialError
      && error.code === "API_CREDENTIAL_SCOPE_FORBIDDEN",
  );
});

test("tampered or revoked token is unauthorized without revealing verifier", async () => {
  const store = new MemoryStore();
  const service = new ApiCredentialService(store, "server-side-pepper");
  const issued = await service.issue({
    tenantId: "tenant-a",
    namespaceId: "objects",
    scopes: ["object:read"],
  });
  const tampered = `${issued.token.slice(0, -1)}${issued.token.endsWith("A") ? "B" : "A"}`;
  await assert.rejects(
    () => service.authenticate(tampered),
    (error: unknown) => error instanceof ApiCredentialError
      && error.code === "API_CREDENTIAL_UNAUTHORIZED",
  );
  await store.revoke(issued.credential.credentialId);
  await assert.rejects(
    () => service.authenticate(issued.token),
    (error: unknown) => error instanceof ApiCredentialError
      && error.code === "API_CREDENTIAL_UNAUTHORIZED",
  );
});

test("Postgres credential create requires active tenant/namespace and stores verifier not token", async () => {
  const row = {
    credential_id: "11111111-1111-4111-8111-111111111111",
    tenant_id: "tenant-a",
    namespace_id: "objects",
    scopes: ["object:read", "object:write"],
    state: "ACTIVE",
  };
  const sql = new ScriptedSql([[row]]);
  const store = new PostgresApiCredentialStore(sql);
  const created = await store.create({
    credentialId: row.credential_id,
    tenantId: "tenant-a",
    namespaceId: "objects",
    secretVerifier: "a".repeat(64),
    scopes: ["object:write", "object:read"],
  });
  assert.equal(created.state, "ACTIVE");
  assert.match(sql.calls[0].text, /n\.state = 'ACTIVE'/);
  assert.match(sql.calls[0].text, /t\.state = 'ACTIVE'/);
  assert.equal(sql.calls[0].params.includes("a".repeat(64)), true);
});

test("Postgres active lookup excludes revoked/disabled parent lifecycle in SQL", async () => {
  const sql = new ScriptedSql([[{
    credential_id: "11111111-1111-4111-8111-111111111111",
    tenant_id: "tenant-a",
    namespace_id: "objects",
    scopes: "{object:read}",
    state: "ACTIVE",
    secret_verifier: "b".repeat(64),
  }]]);
  const store = new PostgresApiCredentialStore(sql);
  const record = await store.getActive("11111111-1111-4111-8111-111111111111");
  assert.equal(record?.scopes[0], "object:read");
  assert.match(sql.calls[0].text, /c\.state = 'ACTIVE'/);
  assert.match(sql.calls[0].text, /n\.state = 'ACTIVE'/);
  assert.match(sql.calls[0].text, /t\.state = 'ACTIVE'/);
});

test("invalid token/scope syntax fails before durable lookup", async () => {
  const store = new MemoryStore();
  const service = new ApiCredentialService(store, "server-side-pepper");
  await assert.rejects(
    () => service.authenticate("not-a-token"),
    (error: unknown) => error instanceof ApiCredentialError
      && error.code === "API_CREDENTIAL_TOKEN_INVALID",
  );
  await assert.rejects(
    () => service.issue({ tenantId: "tenant-a", namespaceId: "objects", scopes: ["INVALID"] }),
    (error: unknown) => error instanceof ApiCredentialError
      && error.code === "API_SCOPE_INVALID",
  );
  assert.equal(store.records.size, 0);
});
