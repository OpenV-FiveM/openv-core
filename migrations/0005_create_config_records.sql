-- Versioned config records (docs/03-control-plane-and-ui.md §B.2, docs/reference/config.md).
-- Append-only history: rows move draft -> published -> superseded (or draft -> discarded); payloads never change
-- after a row leaves draft.

CREATE TABLE IF NOT EXISTS ov_config_records (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  namespace VARCHAR(64) NOT NULL,
  record_key VARCHAR(64) NOT NULL,
  version INT UNSIGNED NOT NULL,
  status VARCHAR(10) NOT NULL COMMENT 'draft | published | superseded | discarded',
  payload LONGTEXT NOT NULL COMMENT 'JSON: what differs from the seed default',
  schema_version SMALLINT UNSIGNED NOT NULL,
  author VARCHAR(80) NOT NULL COMMENT 'PrincipalId',
  correlation_id CHAR(26) NOT NULL,
  reason VARCHAR(255) NULL,
  created_at DATETIME(3) NOT NULL,
  published_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ov_config_records_version (namespace, record_key, version),
  KEY idx_ov_config_records_status (namespace, status),
  KEY idx_ov_config_records_correlation (correlation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
