CREATE TABLE IF NOT EXISTS tgs_provider_receipts (
  operation_id uuid PRIMARY KEY REFERENCES tgs_operations(operation_id) ON DELETE CASCADE,
  provider_id text NOT NULL,
  bot_slot_id text NOT NULL,
  chat_id text NOT NULL,
  message_thread_id bigint,
  message_id bigint NOT NULL,
  telegram_file_id text,
  telegram_file_unique_id text,
  topic_generation integer,
  manifest_version integer,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tgs_provider_receipts_message_id_positive CHECK (message_id > 0),
  CONSTRAINT tgs_provider_receipts_thread_id_positive CHECK (
    message_thread_id IS NULL OR message_thread_id > 0
  ),
  CONSTRAINT tgs_provider_receipts_generation_positive CHECK (
    topic_generation IS NULL OR topic_generation > 0
  ),
  CONSTRAINT tgs_provider_receipts_manifest_version_positive CHECK (
    manifest_version IS NULL OR manifest_version > 0
  )
);

CREATE INDEX IF NOT EXISTS tgs_provider_receipts_chat_message_idx
  ON tgs_provider_receipts(chat_id, message_id);
