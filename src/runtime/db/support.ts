import type { DbFailure, Result } from '@openv/contracts';
import { ok, parseSqlTime, sqlTime } from '@openv/shared';
import type { DbAdapter } from './adapter.ts';

export function migrationState(db: DbAdapter) {
  return db.query<{ resource: string; name: string; applied_at: unknown }>(
    'SELECT resource, name, applied_at FROM ov_schema_migrations ORDER BY resource, name',
  );
}

export function recentErrors(db: DbAdapter, limit: number) {
  return db.query<{
    level: string;
    scope: string;
    message: string;
    fields: string | null;
    created_at: unknown;
  }>(
    "SELECT level, scope, message, fields, created_at FROM ov_logs WHERE level = 'error' ORDER BY id DESC LIMIT ?",
    [limit],
  );
}

export function configVersions(db: DbAdapter, withPayload: boolean) {
  return db.query<Record<string, unknown>>(
    'SELECT namespace, record_key, version, status, schema_version, published_at' +
      (withPayload ? ', payload' : '') +
      " FROM ov_config_records WHERE status IN ('published', 'draft') ORDER BY namespace, record_key, version",
  );
}

export const insertBundle = (
  db: DbAdapter,
  b: { id: string; createdBy: string; withConfig: boolean; content: string; now: number },
) =>
  db.update(
    'INSERT INTO ov_support_bundles (id, created_by, with_config, size_bytes, content, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [
      b.id,
      b.createdBy,
      b.withConfig ? 1 : 0,
      new TextEncoder().encode(b.content).length,
      b.content,
      sqlTime(b.now),
    ],
  );

export async function listBundles(
  db: DbAdapter,
): Promise<Result<{ id: string; createdAt: number; sizeBytes: number; withConfig: boolean }[], DbFailure>> {
  const rows = await db.query<{ id: string; created_at: unknown; size_bytes: number; with_config: number }>(
    'SELECT id, created_at, size_bytes, with_config FROM ov_support_bundles ORDER BY created_at DESC LIMIT 20',
  );
  if (!rows.ok) return rows;
  return ok(
    rows.value.map((r) => ({
      id: r.id,
      createdAt: parseSqlTime(r.created_at) ?? 0,
      sizeBytes: Number(r.size_bytes),
      withConfig: Number(r.with_config) === 1,
    })),
  );
}

export async function bundleContent(db: DbAdapter, id: string): Promise<Result<string | null, DbFailure>> {
  const row = await db.single<{ content: string }>('SELECT content FROM ov_support_bundles WHERE id = ?', [
    id,
  ]);
  return row.ok ? ok(row.value?.content ?? null) : row;
}
