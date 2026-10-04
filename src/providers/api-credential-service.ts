import { createHmac, timingSafeEqual } from "crypto";
import { hashOperationRequest } from "../control/operation-ledger";
import { SqlExecutor } from "../control/postgres-operation-ledger";

export type ApiCredentialRecord = {
  credentialId: string;
  tenantId: string;
  namespaceId: string;
  scopes: string[];
  state: "ACTIVE" | "REVOKED" | "QUARANTINED";
};

export type ApiCredentialPrincipal = {
  credentialId: string;
  tenantId: string;
  namespaceId: string;
  scopes: string[];
};

export type RecoverableCredentialCreateInput = {
  credentialId: string;
  tenantId: string;
  namespaceId: string;
  secretVerifier: string;
  scopes: string[];
  issuanceKeyHash: string;
  issuanceRequestHash: string;
};

export type RecoverableCredentialCreateResult = {
  credential: ApiCredentialRecord;
  replayed: boolean;
};

export interface ApiCredentialStore {
  createRecoverable(input: RecoverableCredentialCreateInput): Promise<RecoverableCredentialCreateResult>;
  getActive(credentialId: string): Promise<(ApiCredentialRecord & { secretVerifier: string }) | null>;
  revoke(credentialId: string): Promise<void>;
}

export class ApiCredentialError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "ApiCredentialError";
  }
}

type Row = Record<string, unknown>;

function required(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ApiCredentialError(code);
  return value.trim();
}

function hash64(value: unknown, code: string): string {
  const normalized = required(value, code).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) throw new ApiCredentialError(code);
  return normalized;
}

function scope(value: unknown): string {
  const normalized = required(value, "API_SCOPE_REQUIRED");
  if (!/^[a-z][a-z0-9_.-]{0,63}:[a-z][a-z0-9_.-]{0,63}$/.test(normalized)) {
    throw new ApiCredentialError("API_SCOPE_INVALID");
  }
  return normalized;
}

function scopes(values: readonly string[]): string[] {
  if (!Array.isArray(values) || values.length === 0) throw new ApiCredentialError("API_SCOPES_REQUIRED");
  const normalized = [...new Set(values.map(scope))].sort();
  if (normalized.length === 0) throw new ApiCredentialError("API_SCOPES_REQUIRED");
  return normalized;
}

function parseScopes(value: unknown): string[] {
  if (Array.isArray(value)) return scopes(value.map(String));
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      const body = trimmed.slice(1, -1);
      return scopes(body ? body.split(",").map((item) => item.replace(/^"|"$/g, "")) : []);
    }
  }
  throw new ApiCredentialError("API_SCOPES_INVALID");
}

function state(value: unknown): ApiCredentialRecord["state"] {
  const normalized = required(value, "API_CREDENTIAL_STATE_INVALID") as ApiCredentialRecord["state"];
  if (normalized !== "ACTIVE" && normalized !== "REVOKED" && normalized !== "QUARANTINED") {
    throw new ApiCredentialError("API_CREDENTIAL_STATE_INVALID");
  }
  return normalized;
}

function recordFromRow(row: Row): ApiCredentialRecord {
  return {
    credentialId: required(row.credential_id, "API_CREDENTIAL_ID_INVALID"),
    tenantId: required(row.tenant_id, "TENANT_ID_INVALID"),
    namespaceId: required(row.namespace_id, "NAMESPACE_ID_INVALID"),
    scopes: parseScopes(row.scopes),
    state: state(row.state),
  };
}

function sameScopes(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export class PostgresApiCredentialStore implements ApiCredentialStore {
  constructor(private readonly sql: SqlExecutor) {}

  async createRecoverable(input: RecoverableCredentialCreateInput): Promise<RecoverableCredentialCreateResult> {
    const credentialId = required(input.credentialId, "API_CREDENTIAL_ID_REQUIRED");
    const tenantId = required(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = required(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const verifier = hash64(input.secretVerifier, "API_CREDENTIAL_VERIFIER_INVALID");
    const normalizedScopes = scopes(input.scopes);
    const issuanceKeyHash = hash64(input.issuanceKeyHash, "API_CREDENTIAL_ISSUANCE_KEY_HASH_INVALID");
    const issuanceRequestHash = hash64(input.issuanceRequestHash, "API_CREDENTIAL_ISSUANCE_REQUEST_HASH_INVALID");

    const inserted = await this.sql.query<Row>(
      `
      INSERT INTO tgs_api_credentials (
        credential_id, tenant_id, namespace_id, secret_verifier, scopes, state,
        issuance_key_hash, issuance_request_hash
      )
      SELECT $1, n.tenant_id, n.namespace_id, $4, $5, 'ACTIVE', $6, $7
      FROM tgs_namespaces n
      JOIN tgs_tenants t ON t.tenant_id = n.tenant_id
      WHERE n.tenant_id = $2
        AND n.namespace_id = $3
        AND n.state = 'ACTIVE'
        AND t.state = 'ACTIVE'
      ON CONFLICT DO NOTHING
      RETURNING credential_id, tenant_id, namespace_id, scopes, state
      `,
      [
        credentialId,
        tenantId,
        namespaceId,
        verifier,
        normalizedScopes,
        issuanceKeyHash,
        issuanceRequestHash,
      ],
    );
    if (inserted.rows[0]) return { credential: recordFromRow(inserted.rows[0]), replayed: false };

    const existing = await this.sql.query<Row>(
      `
      SELECT credential_id, tenant_id, namespace_id, scopes, state,
             secret_verifier, issuance_key_hash, issuance_request_hash
      FROM tgs_api_credentials
      WHERE issuance_key_hash = $1
      LIMIT 1
      `,
      [issuanceKeyHash],
    );
    const row = existing.rows[0];
    if (!row) throw new ApiCredentialError("API_CREDENTIAL_ISSUANCE_CONFLICT");
    const record = recordFromRow(row);
    const existingVerifier = hash64(row.secret_verifier, "API_CREDENTIAL_VERIFIER_INVALID");
    const existingRequestHash = hash64(
      row.issuance_request_hash,
      "API_CREDENTIAL_ISSUANCE_REQUEST_HASH_INVALID",
    );
    if (
      record.credentialId !== credentialId
      || record.tenantId !== tenantId
      || record.namespaceId !== namespaceId
      || !sameScopes(record.scopes, normalizedScopes)
      || existingVerifier !== verifier
      || existingRequestHash !== issuanceRequestHash
    ) {
      throw new ApiCredentialError("API_CREDENTIAL_IDEMPOTENCY_CONFLICT");
    }
    if (record.state !== "ACTIVE") {
      throw new ApiCredentialError("API_CREDENTIAL_IDEMPOTENCY_NOT_ACTIVE");
    }
    return { credential: record, replayed: true };
  }

  async getActive(credentialIdInput: string): Promise<(ApiCredentialRecord & { secretVerifier: string }) | null> {
    const credentialId = required(credentialIdInput, "API_CREDENTIAL_ID_REQUIRED");
    const result = await this.sql.query<Row>(
      `
      SELECT c.credential_id, c.tenant_id, c.namespace_id, c.scopes, c.state, c.secret_verifier
      FROM tgs_api_credentials c
      JOIN tgs_namespaces n
        ON n.tenant_id = c.tenant_id
       AND n.namespace_id = c.namespace_id
       AND n.state = 'ACTIVE'
      JOIN tgs_tenants t
        ON t.tenant_id = c.tenant_id
       AND t.state = 'ACTIVE'
      WHERE c.credential_id = $1
        AND c.state = 'ACTIVE'
      LIMIT 1
      `,
      [credentialId],
    );
    if (!result.rows[0]) return null;
    const base = recordFromRow(result.rows[0]);
    const secretVerifier = hash64(result.rows[0].secret_verifier, "API_CREDENTIAL_VERIFIER_INVALID");
    return { ...base, secretVerifier };
  }

  async revoke(credentialIdInput: string): Promise<void> {
    const credentialId = required(credentialIdInput, "API_CREDENTIAL_ID_REQUIRED");
    await this.sql.query<Row>(
      `UPDATE tgs_api_credentials
       SET state = 'REVOKED', revoked_at = COALESCE(revoked_at, now()), updated_at = now()
       WHERE credential_id = $1 AND state = 'ACTIVE'`,
      [credentialId],
    );
  }
}

function verifier(pepper: string, credentialId: string, secret: string): string {
  return createHmac("sha256", pepper)
    .update(credentialId, "utf8")
    .update("\0", "utf8")
    .update(secret, "utf8")
    .digest("hex");
}

function domainHmac(pepper: string, domain: string, value: string): Buffer {
  return createHmac("sha256", pepper)
    .update(domain, "utf8")
    .update("\0", "utf8")
    .update(value, "utf8")
    .digest();
}

function deterministicCredentialId(pepper: string, idempotencyKey: string): string {
  const bytes = Buffer.from(domainHmac(pepper, "credential-id", idempotencyKey).subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function idempotencyKey(value: unknown): string {
  const normalized = required(value, "IDEMPOTENCY_KEY_REQUIRED");
  if (normalized.length < 8 || normalized.length > 200 || /[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new ApiCredentialError("IDEMPOTENCY_KEY_INVALID");
  }
  return normalized;
}

function parseToken(tokenInput: string): { credentialId: string; secret: string } {
  const token = required(tokenInput, "API_CREDENTIAL_TOKEN_REQUIRED");
  const match = /^tgs_v1\.([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/i.exec(token);
  if (!match) throw new ApiCredentialError("API_CREDENTIAL_TOKEN_INVALID");
  return { credentialId: match[1].toLowerCase(), secret: match[2] };
}

export class ApiCredentialService {
  private readonly pepper: string;

  constructor(private readonly store: ApiCredentialStore, pepperInput: string) {
    this.pepper = required(pepperInput, "API_CREDENTIAL_PEPPER_REQUIRED");
  }

  async issue(input: {
    tenantId: string;
    namespaceId: string;
    scopes: string[];
    idempotencyKey: string;
  }): Promise<{ token: string; credential: ApiCredentialRecord; replayed: boolean }> {
    const tenantId = required(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = required(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const normalizedScopes = scopes(input.scopes);
    const key = idempotencyKey(input.idempotencyKey);
    const requestHash = hashOperationRequest({ tenantId, namespaceId, scopes: normalizedScopes });
    const issuanceKeyHash = domainHmac(this.pepper, "credential-issuance-key", key).toString("hex");
    const credentialId = deterministicCredentialId(this.pepper, key);
    const secret = domainHmac(
      this.pepper,
      "credential-secret",
      `${key}\0${requestHash}`,
    ).toString("base64url");
    const secretVerifier = verifier(this.pepper, credentialId, secret);
    const created = await this.store.createRecoverable({
      credentialId,
      tenantId,
      namespaceId,
      secretVerifier,
      scopes: normalizedScopes,
      issuanceKeyHash,
      issuanceRequestHash: requestHash,
    });
    return {
      token: `tgs_v1.${credentialId}.${secret}`,
      credential: created.credential,
      replayed: created.replayed,
    };
  }

  async authenticate(tokenInput: string, requiredScope?: string): Promise<ApiCredentialPrincipal> {
    const parsed = parseToken(tokenInput);
    const credential = await this.store.getActive(parsed.credentialId);
    if (!credential) throw new ApiCredentialError("API_CREDENTIAL_UNAUTHORIZED");
    const calculated = verifier(this.pepper, parsed.credentialId, parsed.secret);
    const expectedBytes = Buffer.from(credential.secretVerifier, "hex");
    const actualBytes = Buffer.from(calculated, "hex");
    if (expectedBytes.length !== actualBytes.length || !timingSafeEqual(expectedBytes, actualBytes)) {
      throw new ApiCredentialError("API_CREDENTIAL_UNAUTHORIZED");
    }
    if (requiredScope && !credential.scopes.includes(scope(requiredScope))) {
      throw new ApiCredentialError("API_CREDENTIAL_SCOPE_FORBIDDEN");
    }
    return {
      credentialId: credential.credentialId,
      tenantId: credential.tenantId,
      namespaceId: credential.namespaceId,
      scopes: [...credential.scopes],
    };
  }

  async revoke(credentialIdInput: string): Promise<void> {
    const credentialId = required(credentialIdInput, "API_CREDENTIAL_ID_REQUIRED");
    await this.store.revoke(credentialId);
  }
}
