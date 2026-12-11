import type { ModuleDbFailure, Result, SqlParam, SqlStatement, SqlStatementResult } from '@openv/contracts';
import { err, ok } from '@openv/shared';
import { foreignTables } from '../../domain/db/ownership.ts';
import { kernel } from '../kernel.ts';
import type { Row } from './adapter.ts';

// Module SQL (docs/reference/sdk.md#database): through the kernel's adapter, only on the module's own tables.
// Pattern: Framework-V `packages/core-server/src/db.ts` (`Db.migrate`), with OpenV's adapter and ownership check.

const MAX_SQL = 10_000;
const MAX_PARAMS = 500;
const MAX_STATEMENTS = 50;

type Outcome<T> = Promise<Result<T, ModuleDbFailure>>;

const validParams = (params: unknown): params is SqlParam[] =>
  Array.isArray(params) &&
  params.length <= MAX_PARAMS &&
  params.every((p) => p === null || ['string', 'number', 'boolean'].includes(typeof p));

/** Undefined when the call may run; otherwise why not. */
function refuse(resource: string, sql: unknown, params: unknown): Result<never, ModuleDbFailure> | undefined {
  if (typeof sql !== 'string' || sql.length === 0 || sql.length > MAX_SQL || !validParams(params))
    return err(
      'db_error',
      'sql must be a non-empty string and params an array of strings, numbers, booleans or null',
    );
  const outcome = kernel.migrations.results().get(resource);
  if (!outcome?.ok) return err('not_migrated', `${resource} has not migrated: await Db.migrate() first`);
  const foreign = foreignTables(sql, new Set(outcome.tables));
  if (foreign.length > 0) return err('foreign_table', `${foreign.join(', ')} is not created by ${resource}`);
  return undefined;
}

const options = (correlationId: string | null) => (correlationId ? { correlationId } : {});

export async function moduleMigrate(resource: string): Outcome<string[]> {
  if (!(await kernel.ready)) return err('db_unavailable', 'openv-core failed to boot; see doctor');
  const outcome = await kernel.migrations.migrate(resource, true);
  return outcome.ok ? ok(outcome.newlyApplied) : err('not_migrated', outcome.reason);
}

export const moduleQuery = (
  resource: string,
  sql: string,
  params: SqlParam[],
  correlationId: string | null,
): Outcome<Row[]> =>
  Promise.resolve(refuse(resource, sql, params) ?? kernel.db.query(sql, params, options(correlationId)));

export const moduleSingle = (
  resource: string,
  sql: string,
  params: SqlParam[],
  correlationId: string | null,
): Outcome<Row | null> =>
  Promise.resolve(refuse(resource, sql, params) ?? kernel.db.single(sql, params, options(correlationId)));

export const moduleScalar = (
  resource: string,
  sql: string,
  params: SqlParam[],
  correlationId: string | null,
): Outcome<unknown> =>
  Promise.resolve(refuse(resource, sql, params) ?? kernel.db.scalar(sql, params, options(correlationId)));

export const moduleInsert = (
  resource: string,
  sql: string,
  params: SqlParam[],
  correlationId: string | null,
): Outcome<number> =>
  Promise.resolve(refuse(resource, sql, params) ?? kernel.db.insert(sql, params, options(correlationId)));

export const moduleUpdate = (
  resource: string,
  sql: string,
  params: SqlParam[],
  correlationId: string | null,
): Outcome<number> =>
  Promise.resolve(refuse(resource, sql, params) ?? kernel.db.update(sql, params, options(correlationId)));

const changed = (raw: unknown): number =>
  Array.isArray(raw) ? raw.length : Number((raw as { affectedRows?: number } | null)?.affectedRows ?? 0);

export async function moduleTransaction(
  resource: string,
  statements: SqlStatement[],
  correlationId: string | null,
): Outcome<SqlStatementResult[]> {
  if (!Array.isArray(statements) || statements.length === 0 || statements.length > MAX_STATEMENTS)
    return err('db_error', `a transaction takes 1–${MAX_STATEMENTS} statements`);
  for (const s of statements) {
    const refused = refuse(resource, s?.sql, s?.params ?? []);
    if (refused) return refused;
  }
  const results: SqlStatementResult[] = [];
  let missing: number | null = null;
  const done = await kernel.db.transaction(
    `${resource} transaction (${statements.length})`,
    async (tx) => {
      for (const [i, s] of statements.entries()) {
        const raw = await tx.query(s.sql, s.params ?? []);
        if (s.requireRow && changed(raw) === 0) {
          missing = i;
          return false;
        }
        const r = raw as { insertId?: number; affectedRows?: number };
        results.push(
          Array.isArray(raw)
            ? (raw as Row[])
            : { insertId: Number(r?.insertId ?? 0), affectedRows: Number(r?.affectedRows ?? 0) },
        );
      }
      return true;
    },
    options(correlationId),
  );
  if (!done.ok) return done;
  if (missing !== null) return err('no_row', `statement ${missing + 1} changed no row`);
  return done.value ? ok(results) : err('db_error', 'rolled back');
}
