/**
 * Splits a migration file into single statements: oxmysql runs one statement per query. Understands quotes,
 * backticks and `--`, `#` and block comments. `DELIMITER` (stored procedures, triggers) is not supported.
 * Pattern: Framework-V `fv-core/src/server/db/services/sql.ts`.
 */
export function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let quote: string | null = null;
  let i = 0;

  while (i < sql.length) {
    const char = sql[i]!;
    const next = sql[i + 1];

    if (quote) {
      current += char;
      if (char === '\\' && quote !== '`' && next !== undefined) {
        current += next;
        i += 2;
        continue;
      }
      if (char === quote) quote = null;
      i += 1;
      continue;
    }

    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      current += char;
      i += 1;
      continue;
    }

    if ((char === '-' && next === '-' && /\s/.test(sql[i + 2] ?? ' ')) || char === '#') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      continue;
    }

    if (char === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      continue;
    }

    if (char === ';') {
      if (current.trim()) statements.push(current.trim());
      current = '';
      i += 1;
      continue;
    }

    current += char;
    i += 1;
  }

  if (current.trim()) statements.push(current.trim());
  return statements;
}

/** Line endings are normalised so a checkout on Windows produces the same checksum. */
export const normaliseSql = (sql: string): string => sql.replace(/\r\n/g, '\n');
