CREATE TABLE IF NOT EXISTS tgs_group_pools (
  pool_id uuid PRIMARY KEY,
  pool_key text NOT NULL UNIQUE,
  storage_class text NOT NULL,
  state text NOT NULL CHECK (state IN (
    'STANDBY','VERIFYING','ACTIVE','DRAINING','READ_ONLY','RETIRED','QUARANTINED'
  )),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tgs_groups (
  group_id uuid PRIMARY KEY,
  pool_id uuid NOT NULL REFERENCES tgs_group_pools(pool_id),
  provider_id text NOT NULL,
  bot_slot_id text NOT NULL,
  telegram_chat_id text NOT NULL,
  shard_key text NOT NULL,
  state text NOT NULL CHECK (state IN (
    'STANDBY','VERIFYING','ACTIVE','DRAINING','READ_ONLY','RETIRED','QUARANTINED'
  )),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pool_id, shard_key),
  UNIQUE (provider_id, bot_slot_id, telegram_chat_id)
);

CREATE TABLE IF NOT EXISTS tgs_routes (
  route_id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  namespace_id text NOT NULL,
  route_key text NOT NULL,
  pool_id uuid NOT NULL REFERENCES tgs_group_pools(pool_id),
  state text NOT NULL CHECK (state IN ('ACTIVE','READ_ONLY','RETIRED','QUARANTINED')),
  active_generation integer NOT NULL DEFAULT 0 CHECK (active_generation >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, namespace_id, route_key)
);

CREATE TABLE IF NOT EXISTS tgs_topic_generations (
  topic_generation_id uuid PRIMARY KEY,
  route_id uuid NOT NULL REFERENCES tgs_routes(route_id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES tgs_groups(group_id),
  generation integer NOT NULL CHECK (generation > 0),
  reservation_key text NOT NULL,
  telegram_thread_id bigint,
  state text NOT NULL CHECK (state IN (
    'PROVISIONING','ACTIVE','SEALING','SEALED','REOPENED','DELETING','DELETED','QUARANTINED'
  )),
  created_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz,
  sealed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (route_id, generation),
  UNIQUE (route_id, reservation_key)
);

CREATE UNIQUE INDEX IF NOT EXISTS tgs_topic_generations_physical_topic_uidx
  ON tgs_topic_generations(group_id, telegram_thread_id)
  WHERE telegram_thread_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS tgs_topic_generations_one_provisioning_uidx
  ON tgs_topic_generations(route_id)
  WHERE state = 'PROVISIONING';

CREATE INDEX IF NOT EXISTS tgs_routes_scope_idx
  ON tgs_routes(tenant_id, namespace_id, route_key, state);

CREATE INDEX IF NOT EXISTS tgs_groups_pool_state_idx
  ON tgs_groups(pool_id, state, shard_key);

CREATE INDEX IF NOT EXISTS tgs_topic_generations_route_state_idx
  ON tgs_topic_generations(route_id, state, generation DESC);
