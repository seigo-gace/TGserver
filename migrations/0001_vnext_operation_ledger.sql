BEGIN;

CREATE TABLE IF NOT EXISTS tgs_operations (
  operation_id UUID PRIMARY KEY,
  operation_kind TEXT NOT NULL CHECK (
    operation_kind IN ('EVENT_INGEST', 'OBJECT_PUT', 'OBJECT_DELETE', 'RECONCILE')
  ),
  tenant_id TEXT NOT NULL,
  namespace_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash CHAR(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  state TEXT NOT NULL CHECK (
    state IN (
      'PENDING',
      'DELIVERING',
      'TELEGRAM_COMMITTED',
      'INDEX_PENDING',
      'COMPLETED',
      'FAILED_RETRYABLE',
      'AMBIGUOUS_PROVIDER_ACK'
    )
  ),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),

  provider_id TEXT,
  bot_slot_id TEXT,
  chat_id TEXT,
  message_thread_id BIGINT CHECK (message_thread_id IS NULL OR message_thread_id > 0),
  message_id BIGINT CHECK (message_id IS NULL OR message_id > 0),
  telegram_file_id TEXT,
  telegram_file_unique_id TEXT,
  topic_generation INTEGER CHECK (topic_generation IS NULL OR topic_generation > 0),
  manifest_version INTEGER CHECK (manifest_version IS NULL OR manifest_version > 0),

  last_error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT tgs_operations_idempotency_scope_unique UNIQUE (
    tenant_id,
    namespace_id,
    operation_kind,
    idempotency_key
  ),
  CONSTRAINT tgs_operations_locator_complete CHECK (
    message_id IS NULL OR (
      provider_id IS NOT NULL
      AND bot_slot_id IS NOT NULL
      AND chat_id IS NOT NULL
    )
  )
);

CREATE INDEX IF NOT EXISTS tgs_operations_state_updated_idx
  ON tgs_operations (state, updated_at);

CREATE INDEX IF NOT EXISTS tgs_operations_tenant_namespace_created_idx
  ON tgs_operations (tenant_id, namespace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS tgs_operations_locator_idx
  ON tgs_operations (chat_id, message_id)
  WHERE chat_id IS NOT NULL AND message_id IS NOT NULL;

COMMIT;
