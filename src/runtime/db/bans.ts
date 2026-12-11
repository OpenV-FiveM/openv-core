import type { Ban, DbFailure, Result } from '@openv/contracts';
import { err, ok, parseSqlTime, sqlTime } from '@openv/shared';
import type { DbAdapter } from './adapter.ts';

interface Row {
  id: number;
  account_id: number | null;
  reason: string;
  issued_by: string;
  created_at: unknown;
  expires_at: unknown;
  revoked_at: unknown;
}

const COLUMNS = 'b.id, b.account_id, b.reason, b.issued_by, b.created_at, b.expires_at, b.revoked_at';
const ACTIVE = 'b.revoked_at IS NULL AND (b.expires_at IS NULL OR b.expires_at > ?)';

const toBan = (r: Row): Ban => ({
  id: Number(r.id),
  accountId: r.account_id === null ? null : Number(r.account_id),
  reason: r.reason,
  issuedBy: r.issued_by,
  createdAt: parseSqlTime(r.created_at) ?? 0,
  expiresAt: parseSqlTime(r.expires_at),
  revokedAt: parseSqlTime(r.revoked_at),
});

const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');

/** The longest-lasting active ban matching any of the values (permanent first), or null. */
export async function findActiveBan(
  db: DbAdapter,
  values: readonly string[],
  now: number,
): Promise<Result<Ban | null, DbFailure>> {
  if (values.length === 0) return ok(null);
  const row = await db.single<Row>(
    'SELECT ' +
      COLUMNS +
      ' FROM ov_bans b JOIN ov_ban_identifiers bi ON bi.ban_id = b.id WHERE bi.value IN (' +
      marks(values.length) +
      ') AND ' +
      ACTIVE +
      ' ORDER BY b.expires_at IS NULL DESC, b.expires_at DESC LIMIT 1',
    [...values, sqlTime(now)],
  );
  if (!row.ok) return row;
  return ok(row.value ? toBan(row.value) : null);
}

/** Every identifier and token the account has connected with. */
export async function accountValues(db: DbAdapter, accountId: number): Promise<Result<string[], DbFailure>> {
  const rows = await db.query<{ value: string }>(
    'SELECT value FROM ov_account_identifiers WHERE account_id = ?',
    [accountId],
  );
  return rows.ok ? ok(rows.value.map((r) => r.value)) : rows;
}

/** One transaction: the ban and every value it matches. */
export async function insertBan(
  db: DbAdapter,
  ban: {
    accountId: number | null;
    values: readonly string[];
    reason: string;
    issuedBy: string;
    correlationId: string;
    now: number;
    expiresAt: number | null;
  },
): Promise<Result<number, DbFailure>> {
  if (ban.values.length === 0) return err('db_error', 'a ban needs at least one identifier');
  let banId = 0;
  const committed = await db.transaction(
    'insert ban',
    async (tx) => {
      const header = (await tx.query(
        'INSERT INTO ov_bans (account_id, reason, issued_by, correlation_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
        [
          ban.accountId,
          ban.reason,
          ban.issuedBy,
          ban.correlationId,
          sqlTime(ban.now),
          ban.expiresAt === null ? null : sqlTime(ban.expiresAt),
        ],
      )) as { insertId?: number };
      banId = Number(header.insertId ?? 0);
      if (!banId) return false;
      await tx.query(
        'INSERT IGNORE INTO ov_ban_identifiers (ban_id, value) VALUES ' +
          ban.values.map(() => '(?, ?)').join(', '),
        ban.values.flatMap((v) => [banId, v]),
      );
      return true;
    },
    { correlationId: ban.correlationId },
  );
  if (!committed.ok) return committed;
  return committed.value ? ok(banId) : err('db_error', 'ban insert rolled back');
}

/** Lifts active bans by id or by account; answers the ids lifted. */
export async function revokeBans(
  db: DbAdapter,
  target: { banId: number } | { accountId: number },
  revokedBy: string,
  now: number,
): Promise<Result<number[], DbFailure>> {
  const rows = await db.query<{ id: number }>(
    'SELECT b.id FROM ov_bans b WHERE ' +
      ('banId' in target ? 'b.id = ?' : 'b.account_id = ?') +
      ' AND ' +
      ACTIVE,
    ['banId' in target ? target.banId : target.accountId, sqlTime(now)],
  );
  if (!rows.ok) return rows;
  const ids = rows.value.map((r) => Number(r.id));
  if (ids.length === 0) return ok([]);
  const updated = await db.update(
    'UPDATE ov_bans SET revoked_at = ?, revoked_by = ? WHERE revoked_at IS NULL AND id IN (' +
      marks(ids.length) +
      ')',
    [sqlTime(now), revokedBy, ...ids],
  );
  return updated.ok ? ok(ids) : updated;
}

/** Active bans (newest first), or every ban of one account. */
export async function listBans(
  db: DbAdapter,
  accountId: number | null,
  now: number,
): Promise<Result<Ban[], DbFailure>> {
  const rows =
    accountId === null
      ? await db.query<Row>(
          'SELECT ' + COLUMNS + ' FROM ov_bans b WHERE ' + ACTIVE + ' ORDER BY b.id DESC LIMIT 50',
          [sqlTime(now)],
        )
      : await db.query<Row>(
          'SELECT ' + COLUMNS + ' FROM ov_bans b WHERE b.account_id = ? ORDER BY b.id DESC',
          [accountId],
        );
  return rows.ok ? ok(rows.value.map(toBan)) : rows;
}
