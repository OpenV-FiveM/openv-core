import { createHash } from 'node:crypto';
import type { Result } from '@openv/contracts';
import { err, ok, sqlTime } from '@openv/shared';
import { parseMigrationIndex, planMigrations, type MigrationFile } from '../../domain/migrations/plan.ts';
import { normaliseSql, splitStatements } from '../../domain/migrations/sql.ts';
import { foreignTables, tablesCreated } from '../../domain/db/ownership.ts';
import type { Logger } from '../log.ts';
import type { DbAdapter } from './adapter.ts';

// Pattern: Framework-V `fv-core/src/server/db/services/migrations.ts` (docs/01-workspace-and-tooling.md §6.3).

const BOOTSTRAP = `
  CREATE TABLE IF NOT EXISTS ov_schema_migrations (
    resource VARCHAR(64) NOT NULL,
    name VARCHAR(128) NOT NULL,
    checksum CHAR(64) NOT NULL,
    applied_at DATETIME(3) NOT NULL,
    PRIMARY KEY (resource, name)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

export type MigrationOutcome =
  | { ok: true; applied: number; pending: number; newlyApplied: string[]; tables: string[] }
  | { ok: false; reason: string };

const checksum = (sql: string) => createHash('sha256').update(normaliseSql(sql)).digest('hex');

export class MigrationRunner {
  /** Resources migrate one at a time, so two never race on the same table. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly outcomes = new Map<string, MigrationOutcome>();

  constructor(
    private readonly db: DbAdapter,
    private readonly log: Logger,
    private readonly now: () => number,
  ) {}

  async bootstrap(): Promise<Result<true, string>> {
    const created = await this.db.migrate(BOOTSTRAP);
    return created.ok
      ? ok(true)
      : err(created.reason, created.message ?? 'could not create ov_schema_migrations');
  }

  /** `ov_*` table → the resource whose migrations create it, from every resource migrated so far. */
  owners(): Map<string, string> {
    const owners = new Map<string, string>();
    for (const [resource, outcome] of this.outcomes)
      if (outcome.ok) for (const table of outcome.tables) owners.set(table, resource);
    return owners;
  }

  /** The last outcome per resource, for `doctor`. */
  results(): ReadonlyMap<string, MigrationOutcome> {
    return this.outcomes;
  }

  /** `strict`: refuse files that create or touch an `ov_*` table another resource owns (modules). */
  migrate(resource: string, strict = false): Promise<MigrationOutcome> {
    const run = this.queue.then(() => this.apply(resource, strict));
    this.queue = run;
    return run.then((outcome) => {
      this.outcomes.set(resource, outcome);
      if (!outcome.ok) this.log.error(`${resource}: migrations stopped: ${outcome.reason}`);
      else if (outcome.newlyApplied.length > 0)
        this.log.info(`${resource}: applied ${outcome.newlyApplied.join(', ')}`);
      return outcome;
    });
  }

  private async apply(resource: string, strict: boolean): Promise<MigrationOutcome> {
    const listed = parseMigrationIndex(LoadResourceFile(resource, 'migrations/index.json') ?? null);
    if (!listed.ok) return { ok: false, reason: listed.message ?? listed.reason };

    const files: (MigrationFile & { sql: string })[] = [];
    for (const name of listed.value) {
      const sql = LoadResourceFile(resource, `migrations/${name}`);
      if (sql === null || sql === undefined) return { ok: false, reason: `${name} is listed but missing` };
      files.push({ name, sql, checksum: checksum(sql) });
    }

    const tables = [...new Set(files.flatMap((f) => tablesCreated(f.sql)))];
    if (strict) {
      const owners = this.owners();
      const own = new Set(tables);
      for (const file of files)
        for (const table of foreignTables(file.sql, own)) {
          const owner = owners.get(table);
          if (owner && owner !== resource)
            return { ok: false, reason: `${file.name}: ${table} is owned by ${owner}` };
        }
      for (const table of tables) {
        const owner = owners.get(table);
        if (owner && owner !== resource)
          return { ok: false, reason: `${table} is already created by ${owner}` };
      }
    }

    const rows = await this.db.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM ov_schema_migrations WHERE resource = ?',
      [resource],
    );
    if (!rows.ok) return { ok: false, reason: `cannot read ov_schema_migrations (${rows.reason})` };

    const plan = planMigrations(files, new Map(rows.value.map((r) => [r.name, r.checksum])));
    if (!plan.ok) return { ok: false, reason: plan.message ?? plan.reason };

    const newlyApplied: string[] = [];
    for (const file of plan.value.pending) {
      const source = files.find((f) => f.name === file.name)!.sql;
      for (const statement of splitStatements(source)) {
        const result = await this.db.migrate(statement);
        if (!result.ok) {
          return { ok: false, reason: `${file.name}: ${result.message ?? result.reason}` };
        }
      }
      const recorded = await this.db.insert(
        'INSERT INTO ov_schema_migrations (resource, name, checksum, applied_at) VALUES (?, ?, ?, ?)',
        [resource, file.name, file.checksum, sqlTime(this.now())],
      );
      if (!recorded.ok)
        return { ok: false, reason: `${file.name} ran but could not be recorded (${recorded.reason})` };
      newlyApplied.push(file.name);
    }

    return {
      ok: true,
      applied: plan.value.appliedCount + newlyApplied.length,
      pending: 0,
      newlyApplied,
      tables,
    };
  }
}
