import type { CharacterSummary, DbFailure, Gender, NewCharacter, Result } from '@openv/contracts';
import { err, ok, parseSqlTime, sqlTime } from '@openv/shared';
import type { DbAdapter } from './adapter.ts';

export interface StoredCharacter extends CharacterSummary {
  accountId: number;
  deletedAt: number | null;
}

interface Row {
  id: number;
  account_id: number;
  state_id: number;
  first_name: string;
  last_name: string;
  dob: string;
  gender: Gender;
  last_played_at: unknown;
  deleted_at: unknown;
}

// The date comes back as text so the driver's time zone can't shift it.
const COLUMNS =
  'id, account_id, state_id, first_name, last_name, CAST(dob AS CHAR) AS dob, gender, last_played_at, deleted_at';

const toCharacter = (r: Row): StoredCharacter => ({
  id: Number(r.id),
  accountId: Number(r.account_id),
  stateId: Number(r.state_id),
  firstName: r.first_name,
  lastName: r.last_name,
  dob: String(r.dob).slice(0, 10),
  gender: r.gender,
  lastPlayedAt: parseSqlTime(r.last_played_at),
  deletedAt: parseSqlTime(r.deleted_at),
});

export const toSummary = (c: StoredCharacter): CharacterSummary => ({
  id: c.id,
  stateId: c.stateId,
  firstName: c.firstName,
  lastName: c.lastName,
  dob: c.dob,
  gender: c.gender,
  lastPlayedAt: c.lastPlayedAt,
});

export async function listCharacters(
  db: DbAdapter,
  accountId: number,
  withDeleted = false,
): Promise<Result<StoredCharacter[], DbFailure>> {
  const rows = await db.query<Row>(
    'SELECT ' +
      COLUMNS +
      ' FROM ov_characters WHERE account_id = ?' +
      (withDeleted ? '' : ' AND deleted_at IS NULL') +
      ' ORDER BY id',
    [accountId],
  );
  return rows.ok ? ok(rows.value.map(toCharacter)) : rows;
}

/**
 * The state id is the highest so far plus one (at least `stateIdStart`). Callers queue creations (only openv-core
 * writes this table), so two can't pick the same number; the unique key is the backstop.
 */
export async function insertCharacter(
  db: DbAdapter,
  accountId: number,
  input: NewCharacter,
  stateIdStart: number,
  now: number,
): Promise<Result<StoredCharacter, DbFailure>> {
  const inserted = await db.insert(
    'INSERT INTO ov_characters (account_id, state_id, first_name, last_name, dob, gender, created_at) ' +
      'SELECT ?, GREATEST(COALESCE(MAX(state_id) + 1, 0), ?), ?, ?, ?, ?, ? FROM ov_characters',
    [accountId, stateIdStart, input.firstName, input.lastName, input.dob, input.gender, sqlTime(now)],
  );
  if (!inserted.ok) return inserted;
  const row = await db.single<Row>('SELECT ' + COLUMNS + ' FROM ov_characters WHERE id = ?', [
    inserted.value,
  ]);
  if (!row.ok) return row;
  return row.value ? ok(toCharacter(row.value)) : err('db_error', 'character vanished after insert');
}

export async function softDeleteCharacter(
  db: DbAdapter,
  accountId: number,
  id: number,
  now: number,
): Promise<Result<boolean, DbFailure>> {
  const affected = await db.update(
    'UPDATE ov_characters SET deleted_at = ? WHERE id = ? AND account_id = ? AND deleted_at IS NULL',
    [sqlTime(now), id, accountId],
  );
  return affected.ok ? ok(affected.value > 0) : affected;
}

export async function findOwnedCharacter(
  db: DbAdapter,
  accountId: number,
  id: number,
): Promise<Result<StoredCharacter | null, DbFailure>> {
  const row = await db.single<Row>(
    'SELECT ' + COLUMNS + ' FROM ov_characters WHERE id = ? AND account_id = ? AND deleted_at IS NULL',
    [id, accountId],
  );
  if (!row.ok) return row;
  return ok(row.value ? toCharacter(row.value) : null);
}

export interface PlayState {
  position: { x: number; y: number; z: number; heading: number } | null;
  health: number;
  armour: number;
}

export async function loadPlayState(db: DbAdapter, id: number): Promise<Result<PlayState, DbFailure>> {
  const row = await db.single<{ position: unknown; health: number; armour: number }>(
    'SELECT position, health, armour FROM ov_characters WHERE id = ?',
    [id],
  );
  if (!row.ok) return row;
  const raw =
    typeof row.value?.position === 'string' ? JSON.parse(row.value.position) : (row.value?.position ?? null);
  return ok({
    position: raw as PlayState['position'],
    health: Number(row.value?.health ?? 200),
    armour: Number(row.value?.armour ?? 0),
  });
}

/** `position: null` keeps the stored one (the character is inside an instance). */
export async function savePlayState(
  db: DbAdapter,
  id: number,
  state: PlayState,
): Promise<Result<number, DbFailure>> {
  return db.update(
    'UPDATE ov_characters SET position = COALESCE(?, position), health = ?, armour = ? WHERE id = ?',
    [state.position ? JSON.stringify(state.position) : null, state.health, state.armour, id],
  );
}

export async function markPlayed(db: DbAdapter, id: number, now: number): Promise<Result<number, DbFailure>> {
  return db.update('UPDATE ov_characters SET last_played_at = ? WHERE id = ?', [sqlTime(now), id]);
}

/** A live (not deleted) character by state id, or null. */
export async function findByStateId(
  db: DbAdapter,
  stateId: number,
): Promise<Result<StoredCharacter | null, DbFailure>> {
  const row = await db.single<Row>(
    'SELECT ' + COLUMNS + ' FROM ov_characters WHERE state_id = ? AND deleted_at IS NULL',
    [stateId],
  );
  return row.ok ? ok(row.value ? toCharacter(row.value) : null) : row;
}
