-- Telemetry events and stored log lines (docs/02-core-kernel-spec.md §8, docs/reference/telemetry.md).

CREATE TABLE IF NOT EXISTS ov_telemetry_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  stream VARCHAR(32) NOT NULL,
  name VARCHAR(64) NOT NULL,
  correlation_id CHAR(26) NOT NULL,
  actor VARCHAR(80) NULL COMMENT 'PrincipalId',
  subject VARCHAR(80) NULL,
  session_id CHAR(26) NULL,
  data LONGTEXT NULL COMMENT 'JSON',
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_ov_telemetry_events_stream_time (stream, created_at),
  KEY idx_ov_telemetry_events_correlation (correlation_id),
  KEY idx_ov_telemetry_events_session (session_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ov_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  level VARCHAR(8) NOT NULL,
  scope VARCHAR(64) NOT NULL,
  message VARCHAR(1024) NOT NULL,
  fields LONGTEXT NULL COMMENT 'JSON',
  session_id CHAR(26) NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_ov_logs_level_time (level, created_at),
  KEY idx_ov_logs_session (session_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
