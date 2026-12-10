import type { DbFailure, LogEntry, Result, SessionId, TelemetryEvent } from '@openv/contracts';
import { sqlTime } from '@openv/shared';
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
