CREATE TABLE IF NOT EXISTS tgs_providers (
  provider_id text PRIMARY KEY,
  mode text NOT NULL CHECK (mode IN ('HOSTED_BOT_API','LOCAL_BOT_API')),
  state text NOT NULL CHECK (state IN (
    'STANDBY','VERIFYING','ACTIVE','DRAINING','RETIRED','QUARANTINED'
  )),
  capabilities jsonb NOT NULL DEFAULT '{"schemaVersion":1}'::jsonb,
  capability_revision integer NOT NULL DEFAULT 0 CHECK (capability_revision >= 0),
  last_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(capabilities) = 'object')
);

CREATE TABLE IF NOT EXISTS tgs_bot_slots (
  bot_slot_id text PRIMARY KEY,
  provider_id text NOT NULL REFERENCES tgs_providers(provider_id),
  credential_ref text NOT NULL,
  state text NOT NULL CHECK (state IN (
    'STANDBY','VERIFYING','ACTIVE','DRAINING','RETIRED','QUARANTINED'
  )),
  cooldown_until timestamptz,
  last_healthy_at timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, credential_ref)
);

CREATE TABLE IF NOT EXISTS tgs_group_bot_slots (
  group_id uuid NOT NULL REFERENCES tgs_groups(group_id) ON DELETE CASCADE,
  bot_slot_id text NOT NULL REFERENCES tgs_bot_slots(bot_slot_id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('STANDBY','ACTIVE','DRAINING','QUARANTINED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, bot_slot_id)
);

CREATE INDEX IF NOT EXISTS tgs_providers_state_idx
  ON tgs_providers(state, provider_id);

CREATE INDEX IF NOT EXISTS tgs_bot_slots_provider_state_idx
  ON tgs_bot_slots(provider_id, state, cooldown_until, bot_slot_id);

CREATE INDEX IF NOT EXISTS tgs_group_bot_slots_group_state_idx
  ON tgs_group_bot_slots(group_id, state, bot_slot_id);
