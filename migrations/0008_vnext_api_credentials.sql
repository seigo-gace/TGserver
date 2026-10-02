CREATE TABLE IF NOT EXISTS tgs_api_credentials (
  credential_id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  namespace_id text NOT NULL,
  secret_verifier text NOT NULL CHECK (secret_verifier ~ '^[a-f0-9]{64}$'),
  scopes text[] NOT NULL CHECK (cardinality(scopes) > 0),
  state text NOT NULL CHECK (state IN ('ACTIVE','REVOKED','QUARANTINED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, namespace_id)
    REFERENCES tgs_namespaces(tenant_id, namespace_id)
);

CREATE INDEX IF NOT EXISTS tgs_api_credentials_scope_idx
  ON tgs_api_credentials(tenant_id, namespace_id, state);
