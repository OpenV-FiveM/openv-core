import type { DbFailure, GrantEffect, PersonalOverride, Result } from '@openv/contracts';
import { ok, parseSqlTime, sqlTime } from '@openv/shared';
import type { Role } from '../../domain/rbac/roles.ts';
import type { DbAdapter } from './adapter.ts';

export interface StoredOverride extends PersonalOverride {
  id: number;
  accountId: number;
  grantedBy: string;
  reason: string;
}

export async function loadRoles(db: DbAdapter): Promise<Result<Map<string, Role>, DbFailure>> {
  const roles = await db.query<{ name: string; label: string; parent: string | null }>(
    'SELECT name, label, parent FROM ov_rbac_roles',
  );
  if (!roles.ok) return roles;
  const nodes = await db.query<{ role: string; pattern: string; effect: string }>(
    'SELECT role, pattern, effect FROM ov_rbac_role_nodes',
  );
  if (!nodes.ok) return nodes;
  const map = new Map<string, Role>();
  for (const r of roles.value)
    map.set(r.name, { name: r.name, label: r.label, parent: r.parent, grants: [] });
  for (const n of nodes.value) {
    if (n.effect === 'allow' || n.effect === 'deny')
      map.get(n.role)?.grants.push({ pattern: n.pattern, effect: n.effect });
  }
  return ok(map);
}

export async function rolesOfAccount(db: DbAdapter, accountId: number): Promise<Result<string[], DbFailure>> {
  const rows = await db.query<{ role: string }>(
    'SELECT role FROM ov_rbac_role_members WHERE account_id = ?',
    [accountId],
  );
  return rows.ok ? ok(rows.value.map((r) => r.role)) : rows;
}

export async function membersOfRole(db: DbAdapter, role: string): Promise<Result<number[], DbFailure>> {
  const rows = await db.query<{ account_id: number }>(
    'SELECT account_id FROM ov_rbac_role_members WHERE role = ?',
    [role],
  );
  return rows.ok ? ok(rows.value.map((r) => Number(r.account_id))) : rows;
}

interface OverrideRow {
  id: number;
  account_id: number;
  pattern: string;
  effect: string;
  expires_at: unknown;
  granted_by: string;
  reason: string;
}
const OVERRIDE_COLUMNS = 'id, account_id, pattern, effect, expires_at, granted_by, reason';
const toOverride = (r: OverrideRow): StoredOverride => ({
  id: Number(r.id),
  accountId: Number(r.account_id),
  pattern: r.pattern,
  effect: r.effect === 'deny' ? 'deny' : 'allow',
  expiresAt: r.expires_at === null ? null : parseSqlTime(r.expires_at),
  grantedBy: r.granted_by,
  reason: r.reason,
});

export async function overridesOfAccount(
  db: DbAdapter,
  accountId: number,
): Promise<Result<StoredOverride[], DbFailure>> {
  const rows = await db.query<OverrideRow>(
    'SELECT ' + OVERRIDE_COLUMNS + ' FROM ov_rbac_overrides WHERE account_id = ? ORDER BY id',
    [accountId],
  );
  return rows.ok ? ok(rows.value.map(toOverride)) : rows;
}

export async function expiredOverrides(
  db: DbAdapter,
  now: number,
): Promise<Result<StoredOverride[], DbFailure>> {
  const rows = await db.query<OverrideRow>(
    'SELECT ' + OVERRIDE_COLUMNS + ' FROM ov_rbac_overrides WHERE expires_at IS NOT NULL AND expires_at <= ?',
    [sqlTime(now)],
  );
  return rows.ok ? ok(rows.value.map(toOverride)) : rows;
}

/** One override per account and pattern: granting again replaces it. */
export function upsertOverride(
  db: DbAdapter,
  o: {
    accountId: number;
    pattern: string;
    effect: GrantEffect;
    expiresAt: number | null;
    grantedBy: string;
    reason: string;
  },
  now: number,
) {
  return db.update(
    'INSERT INTO ov_rbac_overrides (account_id, pattern, effect, expires_at, granted_by, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE effect = VALUES(effect), expires_at = VALUES(expires_at), granted_by = VALUES(granted_by), reason = VALUES(reason), created_at = VALUES(created_at)',
    [
      o.accountId,
      o.pattern,
      o.effect,
      o.expiresAt === null ? null : sqlTime(o.expiresAt),
      o.grantedBy,
      o.reason.slice(0, 255),
      sqlTime(now),
    ],
  );
}

export const deleteOverride = (db: DbAdapter, accountId: number, pattern: string) =>
  db.update('DELETE FROM ov_rbac_overrides WHERE account_id = ? AND pattern = ?', [accountId, pattern]);

export const deleteOverrideById = (db: DbAdapter, id: number) =>
  db.update('DELETE FROM ov_rbac_overrides WHERE id = ?', [id]);

export const insertMember = (
  db: DbAdapter,
  accountId: number,
  role: string,
  grantedBy: string,
  now: number,
) =>
  db.update(
    'INSERT IGNORE INTO ov_rbac_role_members (account_id, role, granted_by, created_at) VALUES (?, ?, ?, ?)',
    [accountId, role, grantedBy, sqlTime(now)],
  );

export const deleteMember = (db: DbAdapter, accountId: number, role: string) =>
  db.update('DELETE FROM ov_rbac_role_members WHERE account_id = ? AND role = ?', [accountId, role]);

export async function accountExists(db: DbAdapter, accountId: number): Promise<Result<boolean, DbFailure>> {
  const row = await db.single<{ id: number }>('SELECT id FROM ov_accounts WHERE id = ?', [accountId]);
  return row.ok ? ok(row.value !== null) : row;
}
