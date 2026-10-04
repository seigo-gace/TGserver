ALTER TABLE tgs_object_replicas
  ADD COLUMN IF NOT EXISTS repair_generation bigint NOT NULL DEFAULT 0
  CHECK (repair_generation >= 0);

CREATE OR REPLACE FUNCTION tgs_bump_replica_repair_generation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.state = 'HEALTHY' AND NEW.state = 'DEGRADED' THEN
    NEW.repair_generation := OLD.repair_generation + 1;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tgs_object_replicas_repair_generation_bump
  ON tgs_object_replicas;

CREATE TRIGGER tgs_object_replicas_repair_generation_bump
BEFORE UPDATE OF state ON tgs_object_replicas
FOR EACH ROW
EXECUTE FUNCTION tgs_bump_replica_repair_generation();

CREATE TABLE IF NOT EXISTS tgs_replica_repair_attempts (
  attempt_id uuid PRIMARY KEY,
  replica_id uuid NOT NULL REFERENCES tgs_object_replicas(replica_id) ON DELETE CASCADE,
  repair_generation bigint NOT NULL CHECK (repair_generation >= 0),
  chunk_index integer NOT NULL CHECK (chunk_index > 0),
  bytes bigint NOT NULL CHECK (bytes > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  provider_id text NOT NULL CHECK (btrim(provider_id) <> ''),
  bot_slot_id text NOT NULL CHECK (btrim(bot_slot_id) <> ''),
  chat_id text NOT NULL CHECK (btrim(chat_id) <> ''),
  message_thread_id bigint NOT NULL CHECK (message_thread_id > 0),
  state text NOT NULL CHECK (state IN (
    'REQUESTED','NOT_COMMITTED','COMMITTED','AMBIGUOUS'
  )),
  attempt_count integer NOT NULL DEFAULT 1 CHECK (attempt_count > 0),
  message_id bigint CHECK (message_id > 0),
  telegram_file_id text,
  telegram_file_unique_id text,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (replica_id, repair_generation, chunk_index),
  CHECK (state <> 'COMMITTED' OR message_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS tgs_replica_repair_attempts_state_idx
  ON tgs_replica_repair_attempts(state, updated_at, replica_id);

CREATE INDEX IF NOT EXISTS tgs_replica_repair_attempts_replica_generation_idx
  ON tgs_replica_repair_attempts(replica_id, repair_generation, chunk_index);
