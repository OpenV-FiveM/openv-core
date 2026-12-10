-- Redacted support bundles (docs/02-core-kernel-spec.md §9.2, docs/reference/commands.md#support-bundle).
-- Stored here because writing files from FXServer is not verified yet.

CREATE TABLE IF NOT EXISTS ov_support_bundles (
  id CHAR(26) NOT NULL COMMENT 'ULID',
  created_by VARCHAR(80) NOT NULL COMMENT 'PrincipalId',
  with_config TINYINT(1) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  content LONGTEXT NOT NULL COMMENT 'Redacted JSON',
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_ov_support_bundles_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
