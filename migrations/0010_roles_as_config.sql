-- Roles become rbac.roles config records (docs/reference/permissions.md#roles). Memberships now name a config role,
-- so they no longer reference ov_rbac_roles. ov_rbac_roles and ov_rbac_role_nodes stay only for the one-time import
-- at boot (runtime/rbac/roleRecords.ts) and are no longer read once a role record is published.

ALTER TABLE ov_rbac_role_members DROP FOREIGN KEY fk_ov_rbac_role_members_role;
