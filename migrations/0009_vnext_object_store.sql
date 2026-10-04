CREATE TABLE IF NOT EXISTS tgs_objects (
  object_id uuid PRIMARY KEY,
  tenant_id text NOT NULL,
  namespace_id text NOT NULL,
  object_key text NOT NULL,
  state text NOT NULL CHECK (state IN (
    'STAGING','ACTIVE','TOMBSTONED','DELETED','QUARANTINED'
  )),
  current_version bigint NOT NULL DEFAULT 0 CHECK (current_version >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, namespace_id)
    REFERENCES tgs_namespaces(tenant_id, namespace_id),
  UNIQUE (tenant_id, namespace_id, object_key)
);

CREATE TABLE IF NOT EXISTS tgs_object_versions (
  object_id uuid NOT NULL REFERENCES tgs_objects(object_id),
  version bigint NOT NULL CHECK (version > 0),
  state text NOT NULL CHECK (state IN (
    'STAGING','COMMITTED','TOMBSTONED','QUARANTINED'
  )),
  logical_bytes bigint NOT NULL CHECK (logical_bytes >= 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  encryption_profile text NOT NULL,
  encryption_key_id text,
  layout text NOT NULL CHECK (layout IN ('direct','chunked')),
  chunk_count integer NOT NULL CHECK (chunk_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz,
  PRIMARY KEY (object_id, version),
  CHECK (
    (logical_bytes = 0 AND chunk_count = 0)
    OR (logical_bytes > 0 AND chunk_count > 0)
  ),
  CHECK (layout <> 'direct' OR chunk_count <= 1)
);

CREATE TABLE IF NOT EXISTS tgs_object_chunks (
  object_id uuid NOT NULL,
  version bigint NOT NULL,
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
  PRIMARY KEY (object_id, version, chunk_index),
  FOREIGN KEY (object_id, version)
    REFERENCES tgs_object_versions(object_id, version) ON DELETE CASCADE,
  UNIQUE (chat_id, message_id)
);

CREATE INDEX IF NOT EXISTS tgs_objects_scope_state_idx
  ON tgs_objects(tenant_id, namespace_id, state, object_key);
CREATE INDEX IF NOT EXISTS tgs_object_versions_state_idx
  ON tgs_object_versions(object_id, state, version DESC);
CREATE INDEX IF NOT EXISTS tgs_object_chunks_locator_idx
  ON tgs_object_chunks(provider_id, bot_slot_id, chat_id, message_id);
