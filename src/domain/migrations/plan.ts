import type { Result } from '@openv/contracts';
import { err, ok } from '@openv/shared';

export const MIGRATION_FILE = /^\d{4}_[a-z0-9_]+\.sql$/;

export interface MigrationFile {
  name: string;
  checksum: string;
}

export type MigrationPlanFailure = 'invalid_index' | 'checksum_drift' | 'unknown_applied' | 'out_of_order';

export interface MigrationPlan {
  pending: MigrationFile[];
  appliedCount: number;
}

/** Parses `migrations/index.json` (written by the build): a sorted list of `NNNN_name.sql`. */
export function parseMigrationIndex(json: string | null): Result<string[], 'invalid_index'> {
  if (json === null || json.trim() === '') return ok([]);
  let files: unknown;
  try {
    files = JSON.parse(json);
  } catch {
    return err('invalid_index', 'migrations/index.json is not valid JSON');
  }
  if (
    !Array.isArray(files) ||
    !files.every((f): f is string => typeof f === 'string' && MIGRATION_FILE.test(f))
  ) {
    return err('invalid_index', 'migrations/index.json must list files named like 0001_create_things.sql');
  }
  const sorted = [...files].sort();
  if (new Set(files).size !== files.length || sorted.some((f, i) => f !== files[i])) {
    return err('invalid_index', 'migrations/index.json must be sorted and without duplicates');
  }
  return ok(files);
}

/**
 * Decides what to run (docs/01-workspace-and-tooling.md §6.3). Migrations are forward-only and never edited after
 * they are applied, so any of these stops the resource: an applied file whose checksum changed, an applied file
 * that is no longer shipped, or a new file sorted before one that was already applied.
 */
export function planMigrations(
  files: readonly MigrationFile[],
  applied: ReadonlyMap<string, string>,
): Result<MigrationPlan, MigrationPlanFailure> {
  const shipped = new Set(files.map((f) => f.name));
  for (const name of applied.keys()) {
    if (!shipped.has(name)) return err('unknown_applied', `${name} was applied but is no longer shipped`);
  }

  const pending: MigrationFile[] = [];
  for (const file of files) {
    const previous = applied.get(file.name);
    if (previous === undefined) {
      pending.push(file);
      continue;
    }
    if (previous !== file.checksum) {
      return err(
        'checksum_drift',
        `${file.name} was changed after it was applied; add a new migration instead`,
      );
    }
    if (pending.length > 0) {
      return err('out_of_order', `${pending[0]!.name} sorts before the applied ${file.name}; renumber it`);
    }
  }

  return ok({ pending, appliedCount: applied.size });
}
