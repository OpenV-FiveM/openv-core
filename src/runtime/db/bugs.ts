import type { DbFailure, Result } from '@openv/contracts';
import { ok, parseSqlTime, sqlTime } from '@openv/shared';
import type { DbAdapter } from './adapter.ts';

export interface BugReport {
  id: number;
  sessionId: string;
  accountId: number;
  correlationId: string;
  description: string;
  createdAt: number;
}

interface Row {
  id: number;
  session_id: string;
  account_id: number;
  correlation_id: string;
  description: string;
  created_at: unknown;
  snapshot?: string;
}

const toReport = (r: Row): BugReport => ({
  id: Number(r.id),
  sessionId: r.session_id,
  accountId: Number(r.account_id),
  correlationId: r.correlation_id,
  description: r.description,
  createdAt: parseSqlTime(r.created_at) ?? 0,
});

const COLUMNS = 'id, session_id, account_id, correlation_id, description, created_at';

export async function insertBug(
  db: DbAdapter,
  bug: Omit<BugReport, 'id' | 'createdAt'> & { snapshot: string; now: number },
): Promise<Result<number, DbFailure>> {
  const inserted = await db.insert(
    'INSERT INTO ov_bug_reports (session_id, account_id, correlation_id, description, snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [bug.sessionId, bug.accountId, bug.correlationId, bug.description, bug.snapshot, sqlTime(bug.now)],
  );
  return inserted.ok ? ok(Number(inserted.value)) : inserted;
}

export async function listBugs(db: DbAdapter, limit: number): Promise<Result<BugReport[], DbFailure>> {
  const rows = await db.query<Row>('SELECT ' + COLUMNS + ' FROM ov_bug_reports ORDER BY id DESC LIMIT ?', [
    limit,
  ]);
  return rows.ok ? ok(rows.value.map(toReport)) : rows;
}

export async function getBug(
  db: DbAdapter,
  id: number,
): Promise<Result<(BugReport & { snapshot: string }) | null, DbFailure>> {
  const row = await db.single<Row>('SELECT ' + COLUMNS + ', snapshot FROM ov_bug_reports WHERE id = ?', [id]);
  if (!row.ok) return row;
  return ok(row.value ? { ...toReport(row.value), snapshot: row.value.snapshot ?? '' } : null);
}
