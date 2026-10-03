import test from "node:test";
import assert from "node:assert/strict";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  ApiCredentialError,
  ApiCredentialRecord,
  ApiCredentialService,
  ApiCredentialStore,
  PostgresApiCredentialStore,
  RecoverableCredentialCreateInput,
  RecoverableCredentialCreateResult,
} from "./api-credential-service";

class MemoryStore implements ApiCredentialStore {
  readonly records = new Map<string, ApiCredentialRecord & {
    secretVerifier: string;
    issuanceKeyHash: string;
    issuanceRequestHash: string;
  }>();
  readonly byIssuanceKey = new Map<string, string>();

  async createRecoverable(input: RecoverableCredentialCreateInput): Promise<RecoverableCredentialCreateResult> {
    const existingId = this.byIssuanceKey.get(input.issuanceKeyHash);
    if (existingId) {
      const existing = this.records.get(existingId);
      if (!existing) throw new Error("MEMORY_STORE_CORRUPT");
      if (
        existing.credentialId !== input.credentialId
        || existing.tenantId !== input.tenantId
        || existing.namespaceId !== input.namespaceId
        || existing.secretVerifier !== input.secretVerifier
        || existing.issuanceRequestHash !== input.issuanceRequestHash
        || JSON.stringify(existing.scopes) !== JSON.stringify(input.scopes)
      ) throw new ApiCredentialError("API_CREDENTIAL_IDEMPOTENCY_CONFLICT");
      if (existing.state !== "ACTIVE") {
        throw new ApiCredentialError("API_CREDENTIAL_IDEMPOTENCY_NOT_ACTIVE");
      }
      const { secretVerifier: _v, issuanceKeyHash: _k, issuanceRequestHash: _r, ...credential } = existing;
      return { credential, replayed: true };
    }
    const record = {
      credentialId: input.credentialId,
      tenantId: input.tenantId,
      namespaceId: input.namespaceId,
      scopes: [...input.scopes],
      state: "ACTIVE" as const,
      secretVerifier: input.secretVerifier,
      issuanceKeyHash: input.issuanceKeyHash,
      issuanceRequestHash: input.issuanceRequestHash,
    };
    this.records.set(input.credentialId, record);
    this.byIssuanceKey.set(input.issuanceKeyHash, input.credentialId);
    const { secretVerifier: _v, issuanceKeyHash: _k, issuanceRequestHash: _r, ...credential } = record;
    return { credential, replayed: false };
  }

  async getActive(credentialId: string): Promise<(ApiCredentialRecord & { secretVerifier: string }) | null> {
    const record = this.records.get(credentialId);
    if (!record || record.state !== "ACTIVE") return null;
    return {
      credentialId: record.credentialId,
      tenantId: record.tenantId,
      namespaceId: record.namespaceId,
      scopes: [...record.scopes],
      state: record.state,
      secretVerifier: record.secretVerifier,
    };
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

const issueInput = {
  tenantId: "tenant-a",
  namespaceId: "objects",
  scopes: ["object:read", "object:write", "object:read"],
  idempotencyKey: "provision-object-credential-001",
};

test("recoverable credential issue replays the exact same token and stores no raw secret/key", async () => {
  const store = new MemoryStore();
  const service = new ApiCredentialService(store, "server-side-pepper");
  const first = await service.issue(issueInput);
  const replay = await service.issue(issueInput);

  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.equal(replay.token, first.token);
  assert.equal(replay.credential.credentialId, first.credential.credentialId);
  assert.match(first.token, /^tgs_v1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(first.credential.scopes, ["object:read", "object:write"]);
  assert.equal(store.records.size, 1);
  const stored = store.records.get(first.credential.credentialId);
  assert.ok(stored);
  assert.match(stored.secretVerifier, /^[a-f0-9]{64}$/);
  assert.match(stored.issuanceKeyHash, /^[a-f0-9]{64}$/);
  assert.match(stored.issuanceRequestHash, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(stored).includes(issueInput.idempotencyKey), false);
  assert.equal(JSON.stringify(stored).includes(first.token), false);
});

test("same idempotency key with a different issuance request fails closed", async () => {
  const store = new MemoryStore();
  const service = new ApiCredentialService(store, "server-side-pepper");
  await service.issue(issueInput);
  await assert.rejects(
    service.issue({ ...issueInput, scopes: ["object:read"] }),
    (error: unknown) => error instanceof ApiCredentialError
      && error.code === "API_CREDENTIAL_IDEMPOTENCY_CONFLICT",
  );
  assert.equal(store.records.size, 1);
});

test("replay after revoke never reactivates the credential", async () => {
  const store = new MemoryStore();
  const service = new ApiCredentialService(store, "server-side-pepper");
  const issued = await service.issue(issueInput);
  await service.revoke(issued.credential.credentialId);
  await assert.rejects(
    service.issue(issueInput),
    (error: unknown) => error instanceof ApiCredentialError
      && error.code === "API_CREDENTIAL_IDEMPOTENCY_NOT_ACTIVE",
  );
  assert.equal(store.records.get(issued.credential.credentialId)?.state, "REVOKED");
});

test("authenticate is constant-verifier based and enforces scope", async () => {
  const store = new MemoryStore();
  const service = new ApiCredentialService(store, "server-side-pepper");
  const issued = await service.issue({ ...issueInput, scopes: ["object:read"] });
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
  const issued = await service.issue({ ...issueInput, scopes: ["object:read"] });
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

test("Postgres recoverable create requires active parent scope and writes issuance hashes not raw key/token", async () => {
  const row = {
    credential_id: "11111111-1111-4111-8111-111111111111",
    tenant_id: "tenant-a",
    namespace_id: "objects",
    scopes: ["object:read", "object:write"],
    state: "ACTIVE",
  };
  const sql = new ScriptedSql([[row]]);
  const store = new PostgresApiCredentialStore(sql);
  const result = await store.createRecoverable({
    credentialId: row.credential_id,
    tenantId: "tenant-a",
    namespaceId: "objects",
    secretVerifier: "a".repeat(64),
    scopes: ["object:read", "object:write"],
    issuanceKeyHash: "b".repeat(64),
    issuanceRequestHash: "c".repeat(64),
  });
  assert.equal(result.replayed, false);
  assert.equal(result.credential.state, "ACTIVE");
  assert.match(sql.calls[0].text, /n\.state = 'ACTIVE'/);
  assert.match(sql.calls[0].text, /t\.state = 'ACTIVE'/);
  assert.deepEqual(sql.calls[0].params.slice(3), [
    "a".repeat(64),
    ["object:read", "object:write"],
    "b".repeat(64),
    "c".repeat(64),
  ]);
});

test("Postgres replay validates the durable request snapshot before returning existing credential", async () => {
  const row = {
    credential_id: "11111111-1111-4111-8111-111111111111",
    tenant_id: "tenant-a",
    namespace_id: "objects",
    scopes: ["object:read"],
    state: "ACTIVE",
    secret_verifier: "a".repeat(64),
    issuance_key_hash: "b".repeat(64),
    issuance_request_hash: "c".repeat(64),
  };
  const sql = new ScriptedSql([[], [row]]);
  const store = new PostgresApiCredentialStore(sql);
  await assert.rejects(
    store.createRecoverable({
      credentialId: row.credential_id,
      tenantId: "tenant-a",
      namespaceId: "objects",
      secretVerifier: "a".repeat(64),
      scopes: ["object:write"],
      issuanceKeyHash: "b".repeat(64),
      issuanceRequestHash: "d".repeat(64),
    }),
    (error: unknown) => error instanceof ApiCredentialError
      && error.code === "API_CREDENTIAL_IDEMPOTENCY_CONFLICT",
  );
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

test("invalid token/scope/idempotency syntax fails before durable lookup", async () => {
  const store = new MemoryStore();
  const service = new ApiCredentialService(store, "server-side-pepper");
  await assert.rejects(
    () => service.authenticate("not-a-token"),
    (error: unknown) => error instanceof ApiCredentialError
      && error.code === "API_CREDENTIAL_TOKEN_INVALID",
  );
  await assert.rejects(
    () => service.issue({ ...issueInput, scopes: ["INVALID"] }),
    (error: unknown) => error instanceof ApiCredentialError
      && error.code === "API_SCOPE_INVALID",
  );
  await assert.rejects(
    () => service.issue({ ...issueInput, idempotencyKey: "short" }),
    (error: unknown) => error instanceof ApiCredentialError
      && error.code === "IDEMPOTENCY_KEY_INVALID",
  );
  assert.equal(store.records.size, 0);
});
