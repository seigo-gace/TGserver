import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "crypto";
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

export interface ApiCredentialStore {
  create(input: {
    credentialId: string;
    tenantId: string;
    namespaceId: string;
    secretVerifier: string;
    scopes: string[];
  }): Promise<ApiCredentialRecord>;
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

export class PostgresApiCredentialStore implements ApiCredentialStore {
  constructor(private readonly sql: SqlExecutor) {}

  async create(input: {
    credentialId: string;
    tenantId: string;
    namespaceId: string;
    secretVerifier: string;
    scopes: string[];
  }): Promise<ApiCredentialRecord> {
    const credentialId = required(input.credentialId, "API_CREDENTIAL_ID_REQUIRED");
    const tenantId = required(input.tenantId, "TENANT_ID_REQUIRED");
    const namespaceId = required(input.namespaceId, "NAMESPACE_ID_REQUIRED");
    const verifier = required(input.secretVerifier, "API_CREDENTIAL_VERIFIER_REQUIRED").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(verifier)) throw new ApiCredentialError("API_CREDENTIAL_VERIFIER_INVALID");
    const normalizedScopes = scopes(input.scopes);
    const result = await this.sql.query<Row>(
      `
      INSERT INTO tgs_api_credentials (
        credential_id, tenant_id, namespace_id, secret_verifier, scopes, state
      )
      SELECT $1, n.tenant_id, n.namespace_id, $4, $5, 'ACTIVE'
      FROM tgs_namespaces n
      JOIN tgs_tenants t ON t.tenant_id = n.tenant_id
      WHERE n.tenant_id = $2
        AND n.namespace_id = $3
        AND n.state = 'ACTIVE'
        AND t.state = 'ACTIVE'
      RETURNING credential_id, tenant_id, namespace_id, scopes, state
      `,
      [credentialId, tenantId, namespaceId, verifier, normalizedScopes],
    );
    if (!result.rows[0]) throw new ApiCredentialError("API_CREDENTIAL_CREATE_TARGET_INVALID");
    return recordFromRow(result.rows[0]);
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
    const secretVerifier = required(result.rows[0].secret_verifier, "API_CREDENTIAL_VERIFIER_INVALID").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(secretVerifier)) throw new ApiCredentialError("API_CREDENTIAL_VERIFIER_INVALID");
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
  }): Promise<{ token: string; credential: ApiCredentialRecord }> {
    const credentialId = randomUUID();
    const secret = randomBytes(32).toString("base64url");
    const normalizedScopes = scopes(input.scopes);
    const secretVerifier = verifier(this.pepper, credentialId, secret);
    const credential = await this.store.create({
      credentialId,
      tenantId: required(input.tenantId, "TENANT_ID_REQUIRED"),
      namespaceId: required(input.namespaceId, "NAMESPACE_ID_REQUIRED"),
      secretVerifier,
      scopes: normalizedScopes,
    });
    return { token: `tgs_v1.${credentialId}.${secret}`, credential };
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
