ALTER TABLE tgs_groups
  ADD COLUMN IF NOT EXISTS group_key text;

UPDATE tgs_groups
SET group_key = 'legacy:' || group_id::text
WHERE group_key IS NULL OR btrim(group_key) = '';

ALTER TABLE tgs_groups
  ALTER COLUMN group_key SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'tgs_groups_group_key_nonempty'
  ) THEN
    ALTER TABLE tgs_groups
      ADD CONSTRAINT tgs_groups_group_key_nonempty
      CHECK (length(btrim(group_key)) > 0);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS tgs_groups_group_key_uidx
  ON tgs_groups(group_key);

CREATE UNIQUE INDEX IF NOT EXISTS tgs_groups_telegram_chat_id_uidx
  ON tgs_groups(telegram_chat_id);
