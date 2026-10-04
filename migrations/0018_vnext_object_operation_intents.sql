CREATE TABLE IF NOT EXISTS tgs_object_operation_intents (
  operation_id uuid PRIMARY KEY REFERENCES tgs_operations(operation_id) ON DELETE CASCADE,
  operation_kind text NOT NULL CHECK (operation_kind IN ('OBJECT_PUT','OBJECT_DELETE')),
  object_id uuid NOT NULL REFERENCES tgs_objects(object_id) ON DELETE CASCADE,
  version bigint NOT NULL CHECK (version > 0),
  expected_chunks integer NOT NULL CHECK (expected_chunks >= 0),
  logical_bytes bigint CHECK (logical_bytes IS NULL OR logical_bytes >= 0),
  sha256 text CHECK (sha256 IS NULL OR sha256 ~ '^[a-f0-9]{64}$'),
  encryption_profile text,
  encryption_key_id text,
  layout text CHECK (layout IS NULL OR layout IN ('direct','chunked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tgs_object_operation_intents_kind_shape CHECK (
    (
      operation_kind = 'OBJECT_PUT'
      AND logical_bytes IS NOT NULL
      AND sha256 IS NOT NULL
      AND encryption_profile IS NOT NULL
      AND length(btrim(encryption_profile)) > 0
      AND layout IS NOT NULL
      AND (
        (logical_bytes = 0 AND layout = 'direct' AND expected_chunks = 0)
        OR (logical_bytes > 0 AND layout = 'direct' AND expected_chunks = 1)
        OR (logical_bytes > 0 AND layout = 'chunked' AND expected_chunks > 0)
      )
    )
    OR
    (
      operation_kind = 'OBJECT_DELETE'
      AND logical_bytes IS NULL
      AND sha256 IS NULL
      AND encryption_profile IS NULL
      AND encryption_key_id IS NULL
      AND layout IS NULL
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS tgs_object_operation_intents_target_uq
  ON tgs_object_operation_intents(object_id, version, operation_kind);

CREATE INDEX IF NOT EXISTS tgs_object_operation_intents_kind_created_idx
  ON tgs_object_operation_intents(operation_kind, created_at, operation_id);
