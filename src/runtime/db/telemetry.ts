import type { DbFailure, LogEntry, Result, SessionId, TelemetryEvent } from '@openv/contracts';
import { ok, parseSqlTime, sqlTime } from '@openv/shared';
import { encodeJson } from '../../domain/telemetry/queue.ts';
import type { DbAdapter } from './adapter.ts';

const MAX_DATA_CHARS = 16_000;
const clip = (value: string, max: number) => (value.length > max ? value.slice(0, max) : value);

export function insertEvents(db: DbAdapter, batch: TelemetryEvent[]): Promise<Result<number, DbFailure>> {
  const rows = batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
  const params = batch.flatMap((e) => [
    e.stream,
    e.name,
    e.correlationId,
    e.actor,
    e.subject === null ? null : clip(e.subject, 80),
    e.sessionId,
    encodeJson(e.data, MAX_DATA_CHARS),
    sqlTime(e.at),
  ]);
  return db.insert(
    'INSERT INTO ov_telemetry_events (stream, name, correlation_id, actor, subject, session_id, data, created_at) VALUES ' +
      rows,
    params,
  );
}

export type StoredLog = LogEntry & { sessionId: SessionId | null };

export function insertLogs(db: DbAdapter, batch: StoredLog[]): Promise<Result<number, DbFailure>> {
  const rows = batch.map(() => '(?, ?, ?, ?, ?, ?)').join(', ');
  const params = batch.flatMap((e) => [
    e.level,
    clip(e.scope, 64),
    clip(e.message, 1024),
    encodeJson(e.fields, MAX_DATA_CHARS),
    e.sessionId,
    sqlTime(e.at),
  ]);
  return db.insert(
    'INSERT INTO ov_logs (level, scope, message, fields, session_id, created_at) VALUES ' + rows,
    params,
  );
}

export interface StoredEvent {
  id: number;
  stream: string;
  name: string;
  correlationId: string;
  actor: string | null;
  subject: string | null;
  data: string | null;
  createdAt: number;
}

export type EventFilter = {
  by: 'stream' | 'name' | 'correlation_id' | 'subject' | 'session_id';
  value: string;
} | null;

/** Newest first. Only fixed column names reach the SQL; the value is a parameter. */
export async function recentEvents(
  db: DbAdapter,
  filter: EventFilter,
  limit: number,
): Promise<Result<StoredEvent[], DbFailure>> {
  const where = filter ? ' WHERE ' + filter.by + ' = ?' : '';
  const rows = await db.query<{
    id: number;
    stream: string;
    name: string;
    correlation_id: string;
    actor: string | null;
    subject: string | null;
    data: string | null;
    created_at: unknown;
  }>(
    'SELECT id, stream, name, correlation_id, actor, subject, data, created_at FROM ov_telemetry_events' +
      where +
      ' ORDER BY id DESC LIMIT ?',
    filter ? [filter.value, limit] : [limit],
  );
  if (!rows.ok) return rows;
  return ok(
    rows.value.map((r) => ({
      id: Number(r.id),
      stream: r.stream,
      name: r.name,
      correlationId: r.correlation_id,
      actor: r.actor,
      subject: r.subject,
      data: r.data,
      createdAt: parseSqlTime(r.created_at) ?? 0,
    })),
  );
}

export interface AccountEventQuery {
  /** `account:<id>` and each of its `character:<id>`: matched as actor, and as subject outside the ledger stream. */
  principals: string[];
  accountId: number;
  before: number | null;
  stream: string | null;
  limit: number;
}

/**
 * Events an account caused or that happened to it or its characters, plus everything in its sessions; newest first.
 * Ledger subjects are left out because ledger accounts also use `account:<id>`.
 */
export async function accountEvents(
  db: DbAdapter,
  q: AccountEventQuery,
): Promise<Result<StoredEvent[], DbFailure>> {
  const cols = 'id, stream, name, correlation_id, actor, subject, data, created_at';
  const marks = q.principals.map(() => '?').join(', ');
  const tail = (q.before === null ? '' : ' AND id < ?') + (q.stream === null ? '' : ' AND stream = ?');
  const tailParams = [...(q.before === null ? [] : [q.before]), ...(q.stream === null ? [] : [q.stream])];
  const part = (where: string) =>
    '(SELECT ' + cols + ' FROM ov_telemetry_events WHERE ' + where + tail + ' ORDER BY id DESC LIMIT ?)';
  const rows = await db.query<{
    id: number;
    stream: string;
    name: string;
    correlation_id: string;
    actor: string | null;
    subject: string | null;
    data: string | null;
    created_at: unknown;
  }>(
    'SELECT ' +
      cols +
      ' FROM (' +
      part('actor IN (' + marks + ')') +
      ' UNION ' +
      part('subject IN (' + marks + ") AND stream <> 'ledger'") +
      ' UNION ' +
      part('session_id IN (SELECT id FROM ov_sessions WHERE account_id = ?)') +
      ') e ORDER BY id DESC LIMIT ?',
    [
      ...q.principals,
      ...tailParams,
      q.limit,
      ...q.principals,
      ...tailParams,
      q.limit,
      q.accountId,
      ...tailParams,
      q.limit,
      q.limit,
    ],
  );
  if (!rows.ok) return rows;
  return ok(
    rows.value.map((r) => ({
      id: Number(r.id),
      stream: r.stream,
      name: r.name,
      correlationId: r.correlation_id,
      actor: r.actor,
      subject: r.subject,
      data: r.data,
      createdAt: parseSqlTime(r.created_at) ?? 0,
    })),
  );
}

export interface EventSearchQuery {
  stream: string | null;
  name: string | null;
  correlationId: string | null;
  who: string | null;
  before: number | null;
  after: number | null;
  limit: number;
}

/** Every filter given must match; newest first. Only fixed SQL reaches the query; values are parameters. */
export async function searchEvents(
  db: DbAdapter,
  q: EventSearchQuery,
): Promise<Result<StoredEvent[], DbFailure>> {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, ...values: unknown[]) => {
    where.push(sql);
    params.push(...values);
  };
  if (q.stream !== null) add('stream = ?', q.stream);
  if (q.name !== null) add('name = ?', q.name);
  if (q.correlationId !== null) add('correlation_id = ?', q.correlationId);
  if (q.who !== null) add('(actor = ? OR subject = ?)', q.who, q.who);
  if (q.before !== null) add('id < ?', q.before);
  if (q.after !== null) add('id > ?', q.after);
  const rows = await db.query<{
    id: number;
    stream: string;
    name: string;
    correlation_id: string;
    actor: string | null;
    subject: string | null;
    data: string | null;
    created_at: unknown;
  }>(
    'SELECT id, stream, name, correlation_id, actor, subject, data, created_at FROM ov_telemetry_events' +
      (where.length ? ' WHERE ' + where.join(' AND ') : '') +
      ' ORDER BY id DESC LIMIT ?',
    [...params, q.limit],
  );
  if (!rows.ok) return rows;
  return ok(
    rows.value.map((r) => ({
      id: Number(r.id),
      stream: r.stream,
      name: r.name,
      correlationId: r.correlation_id,
      actor: r.actor,
      subject: r.subject,
      data: r.data,
      createdAt: parseSqlTime(r.created_at) ?? 0,
    })),
  );
}
