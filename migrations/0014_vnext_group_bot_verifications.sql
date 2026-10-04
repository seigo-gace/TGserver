CREATE TABLE IF NOT EXISTS tgs_group_bot_verifications (
  group_id uuid NOT NULL REFERENCES tgs_groups(group_id) ON DELETE CASCADE,
  bot_slot_id text NOT NULL REFERENCES tgs_bot_slots(bot_slot_id) ON DELETE CASCADE,
  telegram_chat_id text NOT NULL CHECK (btrim(telegram_chat_id) <> ''),
  forum_enabled boolean NOT NULL,
  can_manage_topics boolean NOT NULL,
  can_delete_messages boolean NOT NULL,
  verified_at timestamptz NOT NULL,
  evidence_revision bigint NOT NULL DEFAULT 1 CHECK (evidence_revision > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, bot_slot_id)
);

CREATE INDEX IF NOT EXISTS tgs_group_bot_verifications_group_verified_idx
  ON tgs_group_bot_verifications(group_id, verified_at DESC, bot_slot_id);
