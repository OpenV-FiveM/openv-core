import type {
  ConfigRecord,
  ConfigStatus,
  CorrelationId,
  DbFailure,
  PrincipalId,
  Result,
} from '@openv/contracts';
import { ok, parseSqlTime, sqlTime } from '@openv/shared';
import { nextVersion } from '../../domain/config/records.ts';
import type { DbAdapter, Transaction } from './adapter.ts';

interface Row {
  namespace: string;
  record_key: string;
  version: number;
  status: string;
  payload: string;
  schema_version: number;
  author: string;
  correlation_id: string;
  reason: string | null;
  created_at: unknown;
  published_at: unknown;
}

const COLUMNS =
  'namespace, record_key, version, status, payload, schema_version, author, correlation_id, reason, created_at, published_at';

function toRecord(r: Row): ConfigRecord {
  let payload: unknown = null;
  try {
    payload = JSON.parse(r.payload);
  } catch {
    payload = null;
  }
  return {
    namespace: r.namespace,
    key: r.record_key,
    version: Number(r.version),
    status: r.status as ConfigStatus,
    payload,
    schemaVersion: Number(r.schema_version),
    author: r.author as PrincipalId,
    correlationId: r.correlation_id as CorrelationId,
    reason: r.reason,
    createdAt: parseSqlTime(r.created_at) ?? 0,
    publishedAt: parseSqlTime(r.published_at),
  };
}

export async function publishedRecords(db: DbAdapter): Promise<Result<ConfigRecord[], DbFailure>> {
  const rows = await db.query<Row>(
    'SELECT ' + COLUMNS + " FROM ov_config_records WHERE status = 'published'",
  );
  return rows.ok ? ok(rows.value.map(toRecord)) : rows;
}

export async function draftRecords(
  db: DbAdapter,
  namespace: string,
): Promise<Result<ConfigRecord[], DbFailure>> {
  const rows = await db.query<Row>(
    'SELECT ' + COLUMNS + " FROM ov_config_records WHERE namespace = ? AND status = 'draft'",
    [namespace],
  );
  return rows.ok ? ok(rows.value.map(toRecord)) : rows;
}

export async function recordHistory(
  db: DbAdapter,
  namespace: string,
  key: string,
): Promise<Result<ConfigRecord[], DbFailure>> {
  const rows = await db.query<Row>(
    'SELECT ' + COLUMNS + ' FROM ov_config_records WHERE namespace = ? AND record_key = ? ORDER BY version',
    [namespace, key],
  );
  return rows.ok ? ok(rows.value.map(toRecord)) : rows;
}

/** Every version of a key, locked until the transaction ends. */
async function lockKey(tx: Transaction, namespace: string, key: string): Promise<ConfigRecord[]> {
  const rows = (await tx.query(
    'SELECT ' +
      COLUMNS +
      ' FROM ov_config_records WHERE namespace = ? AND record_key = ? ORDER BY version FOR UPDATE',
    [namespace, key],
  )) as Row[];
  return rows.map(toRecord);
}

export interface Authored {
  namespace: string;
  key: string;
  author: PrincipalId;
  correlationId: CorrelationId;
  now: number;
}

/** Creates the key's draft, or replaces the open draft's payload. Returns the draft's version. */
export async function saveDraft(
  db: DbAdapter,
  a: Authored & { payload: unknown; schemaVersion: number },
): Promise<Result<number, DbFailure>> {
  let version = 0;
  const done = await db.transaction(
    'config: save draft',
    async (tx) => {
      const rows = await lockKey(tx, a.namespace, a.key);
      const draft = rows.find((r) => r.status === 'draft');
      const json = JSON.stringify(a.payload);
      if (draft) {
        version = draft.version;
        await tx.query(
          "UPDATE ov_config_records SET payload = ?, schema_version = ?, author = ?, correlation_id = ?, created_at = ? WHERE namespace = ? AND record_key = ? AND version = ? AND status = 'draft'",
          [json, a.schemaVersion, a.author, a.correlationId, sqlTime(a.now), a.namespace, a.key, version],
        );
      } else {
        version = nextVersion(rows.map((r) => r.version));
        await tx.query(
          'INSERT INTO ov_config_records (namespace, record_key, version, status, payload, schema_version, author, correlation_id, reason, created_at, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL)',
          [
            a.namespace,
            a.key,
            version,
            'draft',
            json,
            a.schemaVersion,
            a.author,
            a.correlationId,
            sqlTime(a.now),
          ],
        );
      }
      return true;
    },
    { correlationId: a.correlationId },
  );
  return done.ok ? ok(version) : done;
}

export type PublishOutcome = { published: ConfigRecord } | { missing: true };
export type PublishRequest = Authored & { reason: string; fromVersion?: number; expectPayload: string };

/**
 * Publishes the key's open draft (or, with `fromVersion`, a new copy of that version's payload) inside `tx`: the
 * current published row becomes superseded. `expectPayload` guards against a draft changed since it was validated.
 */
async function publishIn(tx: Transaction, a: PublishRequest): Promise<PublishOutcome> {
  const rows = await lockKey(tx, a.namespace, a.key);
  const source =
    a.fromVersion === undefined
      ? rows.find((r) => r.status === 'draft')
      : rows.find((r) => r.version === a.fromVersion && r.status !== 'draft');
  if (!source || JSON.stringify(source.payload) !== a.expectPayload) return { missing: true };

  await tx.query(
    "UPDATE ov_config_records SET status = 'superseded' WHERE namespace = ? AND record_key = ? AND status = 'published'",
    [a.namespace, a.key],
  );
  let version = source.version;
  if (a.fromVersion === undefined) {
    await tx.query(
      "UPDATE ov_config_records SET status = 'published', reason = ?, published_at = ?, author = ?, correlation_id = ? WHERE namespace = ? AND record_key = ? AND version = ?",
      [a.reason.slice(0, 255), sqlTime(a.now), a.author, a.correlationId, a.namespace, a.key, version],
    );
  } else {
    version = nextVersion(rows.map((r) => r.version));
    await tx.query(
      'INSERT INTO ov_config_records (namespace, record_key, version, status, payload, schema_version, author, correlation_id, reason, created_at, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        a.namespace,
        a.key,
        version,
        'published',
        JSON.stringify(source.payload),
        source.schemaVersion,
        a.author,
        a.correlationId,
        a.reason.slice(0, 255),
        sqlTime(a.now),
        sqlTime(a.now),
      ],
    );
  }
  return {
    published: {
      ...source,
      version,
      status: 'published',
      author: a.author,
      correlationId: a.correlationId,
      reason: a.reason,
      publishedAt: a.now,
    },
  };
}

export async function publishRecord(
  db: DbAdapter,
  a: PublishRequest,
): Promise<Result<PublishOutcome, DbFailure>> {
  const set = await publishRecords(db, [a]);
  return set.ok ? ok(set.value[0] ?? { missing: true }) : set;
}

/** A change set: every request publishes in one transaction, or none does (a single `missing` rolls all back). */
export async function publishRecords(
  db: DbAdapter,
  requests: PublishRequest[],
): Promise<Result<PublishOutcome[], DbFailure>> {
  let outcomes: PublishOutcome[] = [];
  const done = await db.transaction(
    requests.length === 1 ? 'config: publish' : 'config: publish set',
    async (tx) => {
      outcomes = [];
      for (const a of requests) {
        const outcome = await publishIn(tx, a);
        if ('missing' in outcome) {
          outcomes = requests.map(() => ({ missing: true }));
          return false;
        }
        outcomes.push(outcome);
      }
      return true;
    },
    { correlationId: requests[0]!.correlationId },
  );
  return done.ok ? ok(outcomes) : done;
}

export async function discardDraft(
  db: DbAdapter,
  namespace: string,
  key: string,
): Promise<Result<number, DbFailure>> {
  return db.update(
    "UPDATE ov_config_records SET status = 'discarded' WHERE namespace = ? AND record_key = ? AND status = 'draft'",
    [namespace, key],
  );
}
