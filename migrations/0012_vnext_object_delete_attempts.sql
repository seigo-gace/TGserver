CREATE TABLE IF NOT EXISTS tgs_object_delete_attempts (
  attempt_id uuid PRIMARY KEY,
  operation_id uuid NOT NULL REFERENCES tgs_operations(operation_id),
  object_id uuid NOT NULL REFERENCES tgs_objects(object_id),
  version bigint NOT NULL CHECK (version > 0),
  chunk_index integer NOT NULL CHECK (chunk_index > 0),
  provider_id text NOT NULL,
  bot_slot_id text NOT NULL,
  chat_id text NOT NULL,
  message_thread_id bigint CHECK (message_thread_id > 0),
  message_id bigint NOT NULL CHECK (message_id > 0),
  telegram_file_id text,
  telegram_file_unique_id text,
  state text NOT NULL CHECK (state IN (
    'REQUESTED','NOT_COMMITTED','DELETED','AMBIGUOUS','CLEANED','QUARANTINED'
  )),
  attempt_count integer NOT NULL DEFAULT 1 CHECK (attempt_count > 0),
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (object_id, version, chunk_index),
  UNIQUE (chat_id, message_id)
);

CREATE INDEX IF NOT EXISTS tgs_object_delete_attempts_state_idx
  ON tgs_object_delete_attempts(state, updated_at, attempt_id);
CREATE INDEX IF NOT EXISTS tgs_object_delete_attempts_operation_idx
  ON tgs_object_delete_attempts(operation_id, state, chunk_index);
