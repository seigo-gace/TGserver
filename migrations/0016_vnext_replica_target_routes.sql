CREATE TABLE IF NOT EXISTS tgs_replica_target_route_bindings (
  tenant_id text NOT NULL,
  namespace_id text NOT NULL,
  primary_route_key text NOT NULL CHECK (btrim(primary_route_key) <> ''),
  target_class text NOT NULL CHECK (btrim(target_class) <> ''),
  target_route_key text NOT NULL CHECK (btrim(target_route_key) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, namespace_id, primary_route_key, target_class),
  FOREIGN KEY (tenant_id, namespace_id, primary_route_key)
    REFERENCES tgs_routes(tenant_id, namespace_id, route_key),
  FOREIGN KEY (tenant_id, namespace_id, target_route_key)
    REFERENCES tgs_routes(tenant_id, namespace_id, route_key),
  CHECK (primary_route_key <> target_route_key)
);

CREATE INDEX IF NOT EXISTS tgs_replica_target_route_bindings_target_idx
  ON tgs_replica_target_route_bindings(
    tenant_id, namespace_id, target_route_key, target_class
  );

ALTER TABLE tgs_replica_repair_attempts
  ADD COLUMN IF NOT EXISTS target_group_id uuid REFERENCES tgs_groups(group_id);

CREATE INDEX IF NOT EXISTS tgs_replica_repair_attempts_target_group_idx
  ON tgs_replica_repair_attempts(target_group_id, state, updated_at)
  WHERE target_group_id IS NOT NULL;
