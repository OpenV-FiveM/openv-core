-- Characters (docs/reference/characters.md). Pattern: Framework-V fv-core migrations/0007_create_characters.sql.
-- Deleting sets deleted_at; the row and its state id are never reused. Phone numbers belong to openv-phone.

CREATE TABLE IF NOT EXISTS ov_characters (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id BIGINT UNSIGNED NOT NULL,
  state_id INT UNSIGNED NOT NULL COMMENT 'Player-facing id, unique forever',
  first_name VARCHAR(32) NOT NULL,
  last_name VARCHAR(32) NOT NULL,
  dob DATE NOT NULL,
  gender ENUM('male', 'female') NOT NULL,
  position JSON NULL COMMENT '{x, y, z, heading} in the shared world',
  health SMALLINT NOT NULL DEFAULT 200,
  armour SMALLINT NOT NULL DEFAULT 0,
  metadata JSON NULL,
  created_at DATETIME(3) NOT NULL,
  last_played_at DATETIME(3) NULL,
  deleted_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ov_characters_state_id (state_id),
  KEY idx_ov_characters_account (account_id, deleted_at),
  CONSTRAINT fk_ov_characters_account FOREIGN KEY (account_id) REFERENCES ov_accounts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
