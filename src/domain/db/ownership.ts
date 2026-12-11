const CREATE_TABLE = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?(ov_[a-z0-9_]+)`?/gi;
const TABLE_NAME = /\bov_[a-z0-9_]+\b/gi;

/** `ov_*` tables a migration file creates. */
export const tablesCreated = (sql: string): string[] => [
  ...new Set([...sql.matchAll(CREATE_TABLE)].map((m) => m[1]!.toLowerCase())),
];

/** `ov_*` names in a statement that the caller doesn't own (docs/reference/database.md#module-tables). */
export function foreignTables(sql: string, owned: ReadonlySet<string>): string[] {
  const names = new Set((sql.match(TABLE_NAME) ?? []).map((t) => t.toLowerCase()));
  return [...names].filter((t) => !owned.has(t));
}
