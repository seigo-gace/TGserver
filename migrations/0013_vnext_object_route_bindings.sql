CREATE TABLE IF NOT EXISTS tgs_object_route_bindings (
  object_id uuid PRIMARY KEY REFERENCES tgs_objects(object_id) ON DELETE CASCADE,
  tenant_id text NOT NULL,
  namespace_id text NOT NULL,
  route_key text NOT NULL CHECK (btrim(route_key) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, namespace_id, route_key)
    REFERENCES tgs_routes(tenant_id, namespace_id, route_key)
);

CREATE INDEX IF NOT EXISTS tgs_object_route_bindings_scope_idx
  ON tgs_object_route_bindings(tenant_id, namespace_id, route_key, object_id);
