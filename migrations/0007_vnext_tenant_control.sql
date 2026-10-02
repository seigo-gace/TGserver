CREATE TABLE IF NOT EXISTS tgs_tenants (
  tenant_id text PRIMARY KEY,
  state text NOT NULL CHECK (state IN (
    'PROVISIONING','ACTIVE','SUSPENDED','RETIRED','QUARANTINED'
  )),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tgs_namespaces (
  tenant_id text NOT NULL REFERENCES tgs_tenants(tenant_id),
  namespace_id text NOT NULL,
  state text NOT NULL CHECK (state IN (
    'PROVISIONING','ACTIVE','READ_ONLY','RETIRED','QUARANTINED'
  )),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, namespace_id)
);

CREATE TABLE IF NOT EXISTS tgs_entitlements (
  entitlement_id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  namespace_id text NOT NULL,
  capability text NOT NULL,
  state text NOT NULL CHECK (state IN (
    'PROVISIONING','ACTIVE','SUSPENDED','REVOKED','QUARANTINED'
  )),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, namespace_id)
    REFERENCES tgs_namespaces(tenant_id, namespace_id),
  UNIQUE (tenant_id, namespace_id, capability)
);

CREATE INDEX IF NOT EXISTS tgs_namespaces_state_idx
  ON tgs_namespaces(tenant_id, state, namespace_id);

CREATE INDEX IF NOT EXISTS tgs_entitlements_scope_idx
  ON tgs_entitlements(tenant_id, namespace_id, state, capability);
