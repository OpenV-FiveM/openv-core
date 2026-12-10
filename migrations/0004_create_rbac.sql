-- Roles, role nodes, members and personal overrides (docs/02-core-kernel-spec.md §4, docs/reference/permissions.md).
-- Pattern from Framework-V migrations/0002_create_permissions.sql: roles inherit their parent's nodes.

CREATE TABLE IF NOT EXISTS ov_rbac_roles (
  name VARCHAR(32) NOT NULL,
  label VARCHAR(64) NOT NULL,
  parent VARCHAR(32) NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (name),
  CONSTRAINT fk_ov_rbac_roles_parent FOREIGN KEY (parent) REFERENCES ov_rbac_roles (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ov_rbac_role_nodes (
  role VARCHAR(32) NOT NULL,
  pattern VARCHAR(96) NOT NULL,
  effect VARCHAR(5) NOT NULL COMMENT 'allow | deny',
  PRIMARY KEY (role, pattern),
  CONSTRAINT fk_ov_rbac_role_nodes_role FOREIGN KEY (role) REFERENCES ov_rbac_roles (name) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ov_rbac_role_members (
  account_id BIGINT UNSIGNED NOT NULL,
  role VARCHAR(32) NOT NULL,
  granted_by VARCHAR(80) NOT NULL COMMENT 'PrincipalId',
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (account_id, role),
  KEY idx_ov_rbac_role_members_role (role),
  CONSTRAINT fk_ov_rbac_role_members_account FOREIGN KEY (account_id) REFERENCES ov_accounts (id),
  CONSTRAINT fk_ov_rbac_role_members_role FOREIGN KEY (role) REFERENCES ov_rbac_roles (name) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ov_rbac_overrides (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  account_id BIGINT UNSIGNED NOT NULL,
  pattern VARCHAR(96) NOT NULL,
  effect VARCHAR(5) NOT NULL COMMENT 'allow | deny',
  expires_at DATETIME(3) NULL COMMENT 'NULL = never',
  granted_by VARCHAR(80) NOT NULL COMMENT 'PrincipalId',
  reason VARCHAR(255) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ov_rbac_overrides_account_pattern (account_id, pattern),
  KEY idx_ov_rbac_overrides_expires (expires_at),
  CONSTRAINT fk_ov_rbac_overrides_account FOREIGN KEY (account_id) REFERENCES ov_accounts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Starting roles (seed defaults; edit them with the role commands).
INSERT IGNORE INTO ov_rbac_roles (name, label, parent, created_at) VALUES ('moderator', 'Moderator', NULL, UTC_TIMESTAMP(3));
INSERT IGNORE INTO ov_rbac_roles (name, label, parent, created_at) VALUES ('admin', 'Admin', 'moderator', UTC_TIMESTAMP(3));
INSERT IGNORE INTO ov_rbac_roles (name, label, parent, created_at) VALUES ('owner', 'Owner', 'admin', UTC_TIMESTAMP(3));
INSERT IGNORE INTO ov_rbac_role_nodes (role, pattern, effect) VALUES ('admin', 'system.rbac.grants.manage', 'allow');
INSERT IGNORE INTO ov_rbac_role_nodes (role, pattern, effect) VALUES ('owner', '*', 'allow');
