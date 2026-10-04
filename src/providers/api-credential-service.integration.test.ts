import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { SqlExecutor, SqlQueryResult } from "../control/postgres-operation-ledger";
import {
  ApiCredentialError,
  ApiCredentialService,
  PostgresApiCredentialStore,
} from "./api-credential-service";

const execFileAsync = promisify(execFile);
const DATABASE_URL = process.env.TGS_POSTGRES_INTEGRATION_URL;
const REQUIRE_INTEGRATION = process.env.TGS_REQUIRE_POSTGRES_INTEGRATION === "1";
if (REQUIRE_INTEGRATION && !DATABASE_URL) throw new Error("TGS_POSTGRES_INTEGRATION_URL_REQUIRED");

function literal(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  if (Array.isArray(value)) return `ARRAY[${value.map(literal).join(",")}]::text[]`;
  throw new Error(`TEST_SQL_PARAM_UNSUPPORTED:${typeof value}`);
}

function bind(text: string, params: readonly unknown[]): string {
  return text.replace(/\$(\d+)/g, (_match, raw: string) => literal(params[Number(raw) - 1]));
}

function csvLine(line: string): string[] {
  const values: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') { current += '"'; i++; }
      else if (char === '"') quoted = false;
      else current += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { values.push(current); current = ""; }
    else current += char;
  }
  values.push(current);
  return values;
}

function parseCsv(text: string): Array<Record<string, unknown>> {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const lines = normalized.split("\n").filter(Boolean);
  if (lines.length < 2) return [];
  const headers = csvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const fields = csvLine(line);
    return Object.fromEntries(headers.map((header, index) => [header, fields[index] === "" ? null : fields[index]]));
  });
}

async function psql(command: string): Promise<string> {
  if (!DATABASE_URL) throw new Error("TGS_POSTGRES_INTEGRATION_URL_REQUIRED");
  const result = await execFileAsync(
    "psql",
    ["-X", "-q", "--csv", "-v", "ON_ERROR_STOP=1", "-d", DATABASE_URL, "-c", command],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  return String(result.stdout ?? "");
}

class PsqlExecutor implements SqlExecutor {
  async query<T extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<SqlQueryResult<T>> {
    const rows = parseCsv(await psql(bind(text, params))) as T[];
    return { rows, rowCount: rows.length };
  }
}

async function reset(): Promise<void> {
  await psql(`
    DROP TABLE IF EXISTS tgs_api_credentials CASCADE;
    DROP TABLE IF EXISTS tgs_entitlements CASCADE;
    DROP TABLE IF EXISTS tgs_namespaces CASCADE;
    DROP TABLE IF EXISTS tgs_tenants CASCADE;
  `);
  const migration7 = await readFile(resolve(process.cwd(), "migrations/0007_vnext_tenant_control.sql"), "utf8");
  const migration8 = await readFile(resolve(process.cwd(), "migrations/0008_vnext_api_credentials.sql"), "utf8");
  const migration17 = await readFile(resolve(process.cwd(), "migrations/0017_vnext_api_credential_issuance.sql"), "utf8");
  await psql(`${migration7}\n${migration8}\n${migration17}\n
    INSERT INTO tgs_tenants (tenant_id, state) VALUES ('tenant-a', 'ACTIVE');
    INSERT INTO tgs_namespaces (tenant_id, namespace_id, state) VALUES ('tenant-a', 'objects', 'ACTIVE');
  `);
}

const request = {
  tenantId: "tenant-a",
  namespaceId: "objects",
  scopes: ["object:read", "object:write"],
  idempotencyKey: "app-object-credential-provision-001",
};

test("real PostgreSQL credential issuance survives lost response/restart without creating an unknown extra credential", {
  skip: !DATABASE_URL,
}, async () => {
  await reset();
  const sql = new PsqlExecutor();
  const firstService = new ApiCredentialService(new PostgresApiCredentialStore(sql), "ci-stable-pepper");
  const first = await firstService.issue(request);
  assert.equal(first.replayed, false);

  const restartedService = new ApiCredentialService(new PostgresApiCredentialStore(sql), "ci-stable-pepper");
  const replay = await restartedService.issue(request);
  assert.equal(replay.replayed, true);
  assert.equal(replay.token, first.token);
  assert.equal(replay.credential.credentialId, first.credential.credentialId);

  const rows = parseCsv(await psql(`
    SELECT credential_id, state, issuance_key_hash, issuance_request_hash, secret_verifier
    FROM tgs_api_credentials
  `));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].credential_id, first.credential.credentialId);
  assert.equal(rows[0].state, "ACTIVE");
  assert.match(String(rows[0].issuance_key_hash), /^[a-f0-9]{64}$/);
  assert.match(String(rows[0].issuance_request_hash), /^[a-f0-9]{64}$/);
  assert.match(String(rows[0].secret_verifier), /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(rows).includes(request.idempotencyKey), false);
  assert.equal(JSON.stringify(rows).includes(first.token), false);
});

test("real PostgreSQL same issuance key with different payload conflicts and cannot create a second active credential", {
  skip: !DATABASE_URL,
}, async () => {
  await reset();
  const service = new ApiCredentialService(new PostgresApiCredentialStore(new PsqlExecutor()), "ci-stable-pepper");
  await service.issue(request);
  await assert.rejects(
    service.issue({ ...request, scopes: ["object:read"] }),
    (error: unknown) => error instanceof ApiCredentialError
      && error.code === "API_CREDENTIAL_IDEMPOTENCY_CONFLICT",
  );
  const rows = parseCsv(await psql("SELECT count(*) AS count FROM tgs_api_credentials"));
  assert.deepEqual(rows, [{ count: "1" }]);
});

test("real PostgreSQL revoked issuance replay is rejected and never reactivates the credential", {
  skip: !DATABASE_URL,
}, async () => {
  await reset();
  const service = new ApiCredentialService(new PostgresApiCredentialStore(new PsqlExecutor()), "ci-stable-pepper");
  const first = await service.issue(request);
  await service.revoke(first.credential.credentialId);
  await assert.rejects(
    service.issue(request),
    (error: unknown) => error instanceof ApiCredentialError
      && error.code === "API_CREDENTIAL_IDEMPOTENCY_NOT_ACTIVE",
  );
  const rows = parseCsv(await psql(`
    SELECT credential_id, state FROM tgs_api_credentials WHERE credential_id = '${first.credential.credentialId}'
  `));
  assert.deepEqual(rows, [{ credential_id: first.credential.credentialId, state: "REVOKED" }]);
});
