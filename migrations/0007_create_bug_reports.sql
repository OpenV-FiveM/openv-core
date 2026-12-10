-- Player bug reports from `bug <text>` (docs/02-core-kernel-spec.md §8, docs/reference/commands.md#bug).

CREATE TABLE IF NOT EXISTS ov_bug_reports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT 'The number the player gives to staff',
  session_id CHAR(26) NOT NULL,
  account_id BIGINT UNSIGNED NOT NULL,
  correlation_id CHAR(26) NOT NULL,
  description VARCHAR(1000) NOT NULL,
  snapshot LONGTEXT NOT NULL COMMENT 'Redacted JSON: position, bucket, zones, recent events, resource versions',
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_ov_bug_reports_created (created_at),
  KEY idx_ov_bug_reports_account (account_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
