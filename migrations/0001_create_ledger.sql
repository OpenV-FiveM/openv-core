-- Double-entry ledger (docs/02-core-kernel-spec.md §3, docs/reference/database.md).
-- Money is integer minor units (BIGINT). Times are UTC DATETIME(3) written by the server.
-- Every statement is idempotent: MariaDB DDL auto-commits, so a file that fails halfway must be safe to re-run.

CREATE TABLE IF NOT EXISTS ov_ledger_accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  owner VARCHAR(80) NOT NULL COMMENT 'PrincipalId, e.g. character:42',
  kind VARCHAR(16) NOT NULL COMMENT 'cash | bank | society | treasury | escrow | system_mint | system_sink',
  currency CHAR(3) NOT NULL,
  balance BIGINT NOT NULL DEFAULT 0 COMMENT 'cache of SUM(ov_ledger_entries.delta)',
  overdraft_limit BIGINT NOT NULL DEFAULT 0,
  frozen TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_ov_ledger_accounts_owner (owner, kind)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ov_ledger_transactions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  idempotency_key VARCHAR(128) NOT NULL,
  correlation_id CHAR(26) NOT NULL,
  category VARCHAR(32) NOT NULL,
  actor VARCHAR(80) NOT NULL COMMENT 'PrincipalId that caused it',
  gross BIGINT NOT NULL,
  tax BIGINT NOT NULL DEFAULT 0,
  tax_rule_id VARCHAR(64) NULL,
  reverses BIGINT UNSIGNED NULL COMMENT 'set only on reversal transactions',
  memo VARCHAR(255) NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ov_ledger_transactions_idempotency (idempotency_key),
  UNIQUE KEY uq_ov_ledger_transactions_reverses (reverses),
  KEY idx_ov_ledger_transactions_correlation (correlation_id),
  KEY idx_ov_ledger_transactions_created (created_at),
  CONSTRAINT fk_ov_ledger_transactions_reverses FOREIGN KEY (reverses) REFERENCES ov_ledger_transactions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ov_ledger_entries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  transaction_id BIGINT UNSIGNED NOT NULL,
  account_id BIGINT UNSIGNED NOT NULL,
  delta BIGINT NOT NULL,
  balance_after BIGINT NOT NULL,
  PRIMARY KEY (id),
  KEY idx_ov_ledger_entries_account (account_id, id),
  KEY idx_ov_ledger_entries_transaction (transaction_id),
  CONSTRAINT fk_ov_ledger_entries_transaction FOREIGN KEY (transaction_id) REFERENCES ov_ledger_transactions (id),
  CONSTRAINT fk_ov_ledger_entries_account FOREIGN KEY (account_id) REFERENCES ov_ledger_accounts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
