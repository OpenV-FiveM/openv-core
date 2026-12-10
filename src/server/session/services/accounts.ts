import type { Account, AccountId, DbFailure, Result } from '@openv/contracts';
import { err, ok, sqlTime } from '@openv/shared';
import type { PlayerIds } from '../../../domain/session/identifiers.ts';
import { kernel } from '../../../runtime/kernel.ts';

/**
 * Creates the account on first connect, refreshes its name otherwise, and records every identifier and token seen
 * (pattern: Framework-V `fv-core/src/server/identity/services/accounts.ts`).
 */
export async function upsertAccount(
  ids: PlayerIds,
  name: string,
  correlationId: string,
): Promise<Result<Account, DbFailure>> {
  const db = kernel.db;
  const now = sqlTime(kernel.now());
  const options = { correlationId };

  const upserted = await db.update(
    'INSERT INTO ov_accounts (license, name, created_at, last_seen_at) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name), last_seen_at = VALUES(last_seen_at)',
    [ids.license, name, now, now],
    options,
  );
  if (!upserted.ok) return upserted;

  const id = await db.scalar<number>('SELECT id FROM ov_accounts WHERE license = ?', [ids.license], options);
  if (!id.ok) return id;
  if (id.value === null) return err('db_error', 'account row missing after insert');

  const rows: [string, 'identifier' | 'token'][] = [
    ...ids.identifiers.map((value): [string, 'identifier'] => [value, 'identifier']),
    ...ids.tokens.map((value): [string, 'token'] => [value, 'token']),
  ];
  if (rows.length > 0) {
    // Placeholders only: one "(?, ?, ?, ?, ?)" group per row; values are always parameters.
    const placeholders = rows.map(() => '(?, ?, ?, ?, ?)').join(', ');
    const recorded = await db.update(
      'INSERT INTO ov_account_identifiers (account_id, value, kind, first_seen_at, last_seen_at) VALUES ' +
        placeholders +
        ' ON DUPLICATE KEY UPDATE last_seen_at = VALUES(last_seen_at)',
      rows.flatMap(([value, kind]) => [id.value, value, kind, now, now]),
      options,
    );
    if (!recorded.ok) return recorded;
  }

  return ok({ id: Number(id.value) as AccountId, license: ids.license, name });
}
