import type { DbFailure, DbHealth, Result } from '@openv/contracts';
import { err, ok } from '@openv/shared';
import { CircuitBreaker } from '../../domain/db/breaker.ts';
import { withDeadline, type Timers } from '../../domain/db/deadline.ts';
import { LatencyWindow } from '../../domain/db/latency.ts';
import type { Logger } from '../log.ts';
import type { DbConfig } from './config.ts';
import type { OxMySQL, QueryParams } from './oxmysql.ts';

export type Row = Record<string, unknown>;

export interface CallOptions {
  /** Logged with slow queries, timeouts and errors. */
  correlationId?: string;
  /** Overrides the default deadline for this call. */
  timeoutMs?: number;
}

export interface Transaction {
  query(sql: string, params?: QueryParams): Promise<unknown>;
}

type Kind = 'read' | 'write' | 'transaction' | 'migration';

/** First line of the SQL, collapsed: what the logs show. Parameter values are never logged. */
const template = (sql: string) => sql.replace(/\s+/g, ' ').trim().slice(0, 160);

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The only way OpenV talks to the database (docs/01-workspace-and-tooling.md §6.2): every call has a deadline,
 * a circuit breaker fails fast when the database is unhealthy, slow calls are logged by SQL template, and every
 * expected failure is a `Result`, never an exception.
 */
export class DbAdapter {
  private readonly breaker: CircuitBreaker;
  private readonly latency = new LatencyWindow();
  private readonly counters = { queries: 0, timeouts: 0, errors: 0, slowQueries: 0, lateResults: 0 };

  constructor(
    private readonly driver: () => OxMySQL,
    private readonly config: DbConfig,
    private readonly timers: Timers,
    private readonly now: () => number,
    private readonly log: Logger,
  ) {
    this.breaker = new CircuitBreaker(
      { threshold: config.breakerThreshold, cooldownMs: config.breakerCooldownMs },
      ({ from, to }) => {
        const line = `circuit breaker ${from} -> ${to}`;
        if (to === 'open') this.log.error(`${line}: database calls are refused until it recovers`);
        else this.log.warn(line);
      },
    );
  }

  query<T = Row>(
    sql: string,
    params: QueryParams = [],
    options: CallOptions = {},
  ): Promise<Result<T[], DbFailure>> {
    return this.run(
      'read',
      sql,
      options,
      async () => ((await this.driver().query_async(sql, params)) as T[] | null) ?? [],
    );
  }

  single<T = Row>(
    sql: string,
    params: QueryParams = [],
    options: CallOptions = {},
  ): Promise<Result<T | null, DbFailure>> {
    return this.run(
      'read',
      sql,
      options,
      async () => ((await this.driver().single_async(sql, params)) as T | undefined) ?? null,
    );
  }

  scalar<T = unknown>(
    sql: string,
    params: QueryParams = [],
    options: CallOptions = {},
  ): Promise<Result<T | null, DbFailure>> {
    return this.run(
      'read',
      sql,
      options,
      async () => ((await this.driver().scalar_async(sql, params)) as T | undefined) ?? null,
    );
  }

  /** Resolves to the new row's auto-increment id. */
  insert(
    sql: string,
    params: QueryParams = [],
    options: CallOptions = {},
  ): Promise<Result<number, DbFailure>> {
    return this.run('write', sql, options, () => this.driver().insert_async(sql, params));
  }

  /** Resolves to the number of affected rows. */
  update(
    sql: string,
    params: QueryParams = [],
    options: CallOptions = {},
  ): Promise<Result<number, DbFailure>> {
    return this.run('write', sql, options, () => this.driver().update_async(sql, params));
  }

  /** DDL and other migration statements, with the long migration deadline. */
  migrate(sql: string, options: CallOptions = {}): Promise<Result<unknown, DbFailure>> {
    return this.run('migration', sql, options, () => this.driver().query_async(sql, []));
  }

  /**
   * One atomic `oxmysql` transaction. `fn` returns `true` to commit or `false` to roll back; a throw also rolls
   * back. Resolves `ok(true)` when committed, `ok(false)` when `fn` chose to roll back.
   */
  transaction(
    label: string,
    fn: (tx: Transaction) => Promise<boolean>,
    options: CallOptions = {},
  ): Promise<Result<boolean, DbFailure>> {
    return this.run('transaction', label, options, async () => {
      let rolledBackByCaller = false;
      const committed = await this.driver().startTransaction(async (query) => {
        const commit = await fn({ query: (sql, params = []) => query(sql, params) });
        if (!commit) rolledBackByCaller = true;
        return commit;
      });
      if (!committed && !rolledBackByCaller) throw new Error('transaction was rolled back by oxmysql');
      return committed;
    });
  }

  health(): DbHealth {
    return {
      breaker: this.breaker.state,
      p50: this.latency.percentile(50),
      p95: this.latency.percentile(95),
      ...this.counters,
    };
  }

  private deadline(kind: Kind): number {
    switch (kind) {
      case 'read':
        return this.config.readTimeoutMs;
      case 'write':
        return this.config.writeTimeoutMs;
      case 'transaction':
        return this.config.transactionTimeoutMs;
      case 'migration':
        return this.config.migrationTimeoutMs;
    }
  }

  private async run<T>(
    kind: Kind,
    sql: string,
    options: CallOptions,
    work: () => Promise<T>,
  ): Promise<Result<T, DbFailure>> {
    const startedAt = this.now();
    if (!this.breaker.tryAcquire(startedAt)) return err('db_unavailable');
    this.counters.queries += 1;

    const ms = options.timeoutMs ?? this.deadline(kind);
    const sqlTemplate = template(sql);
    const fields = { sql: sqlTemplate, correlationId: options.correlationId };

    let pending: Promise<T>;
    try {
      pending = work();
    } catch (error) {
      pending = Promise.reject(error);
    }

    const outcome = await withDeadline(pending, ms, this.timers, (late) => {
      this.counters.lateResults += 1;
      this.log.warn(
        `late ${late.kind === 'ok' ? 'success' : 'failure'} of an abandoned ${kind} call`,
        fields,
      );
    });
    const elapsed = this.now() - startedAt;

    switch (outcome.kind) {
      case 'ok':
        this.breaker.recordSuccess();
        this.latency.add(elapsed);
        if (elapsed >= this.config.slowQueryMs) {
          this.counters.slowQueries += 1;
          this.log.warn(`slow ${kind} (${elapsed} ms)`, fields);
        }
        return ok(outcome.value);
      case 'timeout':
        this.counters.timeouts += 1;
        this.breaker.recordFailure(this.now());
        this.log.error(`${kind} timed out after ${ms} ms and was abandoned`, fields);
        return err('db_timeout_unknown');
      case 'error':
        this.counters.errors += 1;
        this.breaker.recordFailure(this.now());
        this.log.error(`${kind} failed: ${describe(outcome.error)}`, fields);
        return err('db_error', describe(outcome.error));
    }
  }
}
