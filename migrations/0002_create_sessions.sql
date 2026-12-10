-- Accounts, identifiers and sessions (docs/02-core-kernel-spec.md §1, docs/reference/database.md).
-- One account per license: identifier. IP addresses are never stored. FXServer's `source` is never stored either:
-- it is reused, so sessions are keyed by a ULID.

CREATE TABLE IF NOT EXISTS ov_accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  license VARCHAR(160) NOT NULL,
  name VARCHAR(64) NOT NULL COMMENT 'last name seen; display only',
  created_at DATETIME(3) NOT NULL,
  last_seen_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ov_accounts_license (license)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ov_account_identifiers (
  account_id BIGINT UNSIGNED NOT NULL,
  value VARCHAR(160) NOT NULL COMMENT 'e.g. discord:123, or a hardware token',
  kind VARCHAR(10) NOT NULL COMMENT 'identifier | token',
  first_seen_at DATETIME(3) NOT NULL,
  last_seen_at DATETIME(3) NOT NULL,
  PRIMARY KEY (account_id, value),
  KEY idx_ov_account_identifiers_value (value),
  CONSTRAINT fk_ov_account_identifiers_account FOREIGN KEY (account_id) REFERENCES ov_accounts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ov_sessions (
  id CHAR(26) NOT NULL COMMENT 'SessionId (ULID)',
  account_id BIGINT UNSIGNED NOT NULL,
  correlation_id CHAR(26) NOT NULL,
  name VARCHAR(64) NOT NULL COMMENT 'player name at connect',
  started_at DATETIME(3) NOT NULL,
  ended_at DATETIME(3) NULL,
  end_reason VARCHAR(16) NULL COMMENT 'dropped | replaced | kernel_stopped | not_closed',
  drop_message VARCHAR(255) NULL COMMENT 'FXServer drop reason text',
  last_x DECIMAL(9,2) NULL,
  last_y DECIMAL(9,2) NULL,
  last_z DECIMAL(9,2) NULL,
  PRIMARY KEY (id),
  KEY idx_ov_sessions_account (account_id, started_at),
  KEY idx_ov_sessions_open (ended_at),
  CONSTRAINT fk_ov_sessions_account FOREIGN KEY (account_id) REFERENCES ov_accounts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
