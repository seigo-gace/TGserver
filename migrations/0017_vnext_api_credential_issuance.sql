ALTER TABLE tgs_api_credentials
  ADD COLUMN issuance_key_hash text,
  ADD COLUMN issuance_request_hash text;

ALTER TABLE tgs_api_credentials
  ADD CONSTRAINT tgs_api_credentials_issuance_key_hash_check
    CHECK (issuance_key_hash IS NULL OR issuance_key_hash ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT tgs_api_credentials_issuance_request_hash_check
    CHECK (issuance_request_hash IS NULL OR issuance_request_hash ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT tgs_api_credentials_issuance_pair_check
    CHECK ((issuance_key_hash IS NULL) = (issuance_request_hash IS NULL));

CREATE UNIQUE INDEX tgs_api_credentials_issuance_key_uidx
  ON tgs_api_credentials(issuance_key_hash)
  WHERE issuance_key_hash IS NOT NULL;
