import type { DbFailure, Result } from '@openv/contracts';
import { err, ok } from '@openv/shared';
import type { DatabaseProbe } from '../../domain/doctor/checks.ts';
import type { DbAdapter } from './adapter.ts';

interface ProbeRow {
  now_ms: unknown;
  utc_offset: unknown;
  charset: unknown;
}

/** One query for `openv:doctor`: database clock, session time-zone offset and default charset. */
export async function probeDatabase(
  db: DbAdapter,
  now: () => number,
): Promise<Result<DatabaseProbe, DbFailure>> {
  const started = now();
  const row = await db.single<ProbeRow>(
    'SELECT UNIX_TIMESTAMP(NOW(3)) * 1000 AS now_ms, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW()) AS utc_offset, @@character_set_database AS charset',
  );
  if (!row.ok) return row;
  if (!row.value) return err('db_error', 'probe returned no row');
  return ok({
    dbNowMs: Math.round(Number(row.value.now_ms)),
    utcOffsetSeconds: Number(row.value.utc_offset),
    charset: String(row.value.charset),
    latencyMs: now() - started,
  });
}
