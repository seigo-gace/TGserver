CREATE TABLE IF NOT EXISTS tgs_object_replicas (
  replica_id uuid PRIMARY KEY,
  object_id uuid NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  replica_index integer NOT NULL CHECK (replica_index > 0),
  state text NOT NULL CHECK (state IN (
    'STAGING','HEALTHY','DEGRADED','REPAIRING','QUARANTINED','RETIRED'
  )),
  target_class text NOT NULL CHECK (btrim(target_class) <> ''),
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (object_id, version)
    REFERENCES tgs_object_versions(object_id, version) ON DELETE CASCADE,
  UNIQUE (object_id, version, replica_index)
);

CREATE TABLE IF NOT EXISTS tgs_object_replica_chunks (
  replica_id uuid NOT NULL REFERENCES tgs_object_replicas(replica_id) ON DELETE CASCADE,
  chunk_index integer NOT NULL CHECK (chunk_index > 0),
  bytes bigint NOT NULL CHECK (bytes > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  provider_id text NOT NULL,
  bot_slot_id text NOT NULL,
  chat_id text NOT NULL,
  message_thread_id bigint CHECK (message_thread_id > 0),
  message_id bigint NOT NULL CHECK (message_id > 0),
  telegram_file_id text,
  telegram_file_unique_id text,
  PRIMARY KEY (replica_id, chunk_index),
  UNIQUE (chat_id, message_id)
);

CREATE INDEX IF NOT EXISTS tgs_object_replicas_version_state_idx
  ON tgs_object_replicas(object_id, version, state, replica_index);
CREATE INDEX IF NOT EXISTS tgs_object_replicas_repair_idx
  ON tgs_object_replicas(state, updated_at, replica_id);
CREATE INDEX IF NOT EXISTS tgs_object_replica_chunks_locator_idx
  ON tgs_object_replica_chunks(provider_id, bot_slot_id, chat_id, message_id);
