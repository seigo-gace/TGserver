CREATE TABLE IF NOT EXISTS tgs_topic_provision_attempts (
  attempt_id uuid PRIMARY KEY,
  topic_generation_id uuid NOT NULL UNIQUE REFERENCES tgs_topic_generations(topic_generation_id) ON DELETE CASCADE,
  route_id uuid NOT NULL REFERENCES tgs_routes(route_id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES tgs_groups(group_id),
  reservation_key text NOT NULL,
  provider_id text NOT NULL,
  bot_slot_id text NOT NULL,
  telegram_chat_id text NOT NULL,
  topic_name text NOT NULL,
  state text NOT NULL CHECK (state IN (
    'REQUESTED','NOT_COMMITTED','CREATED','ACTIVATED','AMBIGUOUS'
  )),
  attempt_count integer NOT NULL DEFAULT 1 CHECK (attempt_count > 0),
  telegram_thread_id bigint CHECK (telegram_thread_id IS NULL OR telegram_thread_id > 0),
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (route_id, reservation_key),
  CHECK (state NOT IN ('CREATED','ACTIVATED') OR telegram_thread_id IS NOT NULL),
  CHECK (state <> 'NOT_COMMITTED' OR telegram_thread_id IS NULL)
);

CREATE INDEX IF NOT EXISTS tgs_topic_provision_attempts_reconcile_idx
  ON tgs_topic_provision_attempts(state, updated_at, attempt_id)
  WHERE state IN ('REQUESTED','CREATED','AMBIGUOUS');
