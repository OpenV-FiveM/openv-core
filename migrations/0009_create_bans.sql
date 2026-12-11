-- Bans (docs/reference/access.md). Pattern: Framework-V fv-core migrations/0005_create_identity.sql. A ban matches any
-- identifier or hardware token copied into ov_ban_identifiers, so a new account on the same PC is caught too.

CREATE TABLE IF NOT EXISTS ov_bans (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id BIGINT UNSIGNED NULL,
  reason VARCHAR(255) NOT NULL,
  issued_by VARCHAR(80) NOT NULL COMMENT 'principal, e.g. system:console',
  correlation_id CHAR(26) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NULL COMMENT 'NULL = permanent',
  revoked_at DATETIME(3) NULL,
  revoked_by VARCHAR(80) NULL,
  PRIMARY KEY (id),
  KEY idx_ov_bans_account (account_id),
  CONSTRAINT fk_ov_bans_account FOREIGN KEY (account_id) REFERENCES ov_accounts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ov_ban_identifiers (
  ban_id BIGINT UNSIGNED NOT NULL,
  value VARCHAR(160) NOT NULL,
  PRIMARY KEY (ban_id, value),
  KEY idx_ov_ban_identifiers_value (value),
  CONSTRAINT fk_ov_ban_identifiers_ban FOREIGN KEY (ban_id) REFERENCES ov_bans (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
