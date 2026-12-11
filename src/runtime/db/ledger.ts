import type {
  CurrencyCode,
  DbFailure,
  LedgerAccount,
  LedgerAccountId,
  LedgerAccountKind,
  LedgerEntry,
  LedgerTransactionId,
  MinorUnits,
  PrincipalId,
  Result,
  StatementLine,
  TransactionCategory,
} from '@openv/contracts';
import { ok, parseSqlTime, sqlTime } from '@openv/shared';
import type { DbAdapter, Transaction } from './adapter.ts';

// The ledger's SQL (docs/02-core-kernel-spec.md §3.3). Only SELECT results are relied on inside a transaction
// (oxmysql documents rows for SELECT), so new ids are read back by their unique keys.

interface AccountRow {
  id: number;
  owner: string;
  kind: string;
  currency: string;
  balance: number;
  overdraft_limit: number;
  frozen: number | boolean;
}

const ACCOUNT_COLUMNS = 'id, owner, kind, currency, balance, overdraft_limit, frozen';

export const toAccount = (row: AccountRow): LedgerAccount => ({
  id: Number(row.id) as LedgerAccountId,
  owner: row.owner as PrincipalId,
  kind: row.kind as LedgerAccountKind,
  currency: row.currency as CurrencyCode,
  balance: Number(row.balance) as MinorUnits,
  overdraftLimit: Number(row.overdraft_limit) as MinorUnits,
  frozen: Boolean(Number(row.frozen)),
});

const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(', ');

export interface StoredTransaction {
  id: LedgerTransactionId;
  idempotencyKey: string;
  correlationId: string;
  category: TransactionCategory;
  actor: string;
  gross: MinorUnits;
  tax: MinorUnits;
  taxRuleId: string | null;
  reverses: LedgerTransactionId | null;
  entries: LedgerEntry[];
}

interface TransactionRow {
  id: number;
  idempotency_key: string;
  correlation_id: string;
  category: string;
  actor: string;
  gross: number;
  tax: number;
  tax_rule_id: string | null;
  reverses: number | null;
}
interface EntryRow {
  account_id: number;
  delta: number;
  balance_after: number;
}

const toEntry = (row: EntryRow): LedgerEntry => ({
  account: Number(row.account_id) as LedgerAccountId,
  delta: Number(row.delta) as MinorUnits,
  balanceAfter: Number(row.balance_after) as MinorUnits,
});

const TX_COLUMNS = 'id, idempotency_key, correlation_id, category, actor, gross, tax, tax_rule_id, reverses';

async function withEntries(
  db: DbAdapter,
  row: TransactionRow | null,
): Promise<Result<StoredTransaction | null, DbFailure>> {
  if (!row) return ok(null);
  const entries = await db.query<EntryRow>(
    'SELECT account_id, delta, balance_after FROM ov_ledger_entries WHERE transaction_id = ? ORDER BY id',
    [row.id],
  );
  if (!entries.ok) return entries;
  return ok({
    id: Number(row.id) as LedgerTransactionId,
    idempotencyKey: row.idempotency_key,
    correlationId: row.correlation_id,
    category: row.category as TransactionCategory,
    actor: row.actor,
    gross: Number(row.gross) as MinorUnits,
    tax: Number(row.tax) as MinorUnits,
    taxRuleId: row.tax_rule_id,
    reverses: row.reverses === null ? null : (Number(row.reverses) as LedgerTransactionId),
    entries: entries.value.map(toEntry),
  });
}

export async function findTransactionByKey(db: DbAdapter, key: string) {
  const row = await db.single<TransactionRow>(
    'SELECT ' + TX_COLUMNS + ' FROM ov_ledger_transactions WHERE idempotency_key = ?',
    [key],
  );
  return row.ok ? withEntries(db, row.value) : row;
}

export async function findTransaction(db: DbAdapter, id: number) {
  const row = await db.single<TransactionRow>(
    'SELECT ' + TX_COLUMNS + ' FROM ov_ledger_transactions WHERE id = ?',
    [id],
  );
  return row.ok ? withEntries(db, row.value) : row;
}

export async function isReversed(db: DbAdapter, id: number): Promise<Result<boolean, DbFailure>> {
  const row = await db.single<{ id: number }>('SELECT id FROM ov_ledger_transactions WHERE reverses = ?', [
    id,
  ]);
  return row.ok ? ok(row.value !== null) : row;
}

export async function accountsOf(db: DbAdapter, owner: string): Promise<Result<LedgerAccount[], DbFailure>> {
  const rows = await db.query<AccountRow>(
    'SELECT ' + ACCOUNT_COLUMNS + ' FROM ov_ledger_accounts WHERE owner = ? ORDER BY id',
    [owner],
  );
  return rows.ok ? ok(rows.value.map(toAccount)) : rows;
}

export async function accountsOfKind(
  db: DbAdapter,
  kind: LedgerAccountKind,
): Promise<Result<LedgerAccount[], DbFailure>> {
  const rows = await db.query<AccountRow>(
    'SELECT ' + ACCOUNT_COLUMNS + ' FROM ov_ledger_accounts WHERE kind = ? ORDER BY id',
    [kind],
  );
  return rows.ok ? ok(rows.value.map(toAccount)) : rows;
}

export async function findAccount(
  db: DbAdapter,
  owner: string,
  kind: LedgerAccountKind,
): Promise<Result<LedgerAccount | null, DbFailure>> {
  const row = await db.single<AccountRow>(
    'SELECT ' + ACCOUNT_COLUMNS + ' FROM ov_ledger_accounts WHERE owner = ? AND kind = ? ORDER BY id LIMIT 1',
    [owner, kind],
  );
  return row.ok ? ok(row.value ? toAccount(row.value) : null) : row;
}

export async function insertAccount(
  db: DbAdapter,
  owner: string,
  kind: LedgerAccountKind,
  currency: string,
  now: number,
): Promise<Result<number, DbFailure>> {
  return db.insert(
    'INSERT INTO ov_ledger_accounts (owner, kind, currency, balance, overdraft_limit, frozen, created_at, updated_at) VALUES (?, ?, ?, 0, 0, 0, ?, ?)',
    [owner, kind, currency, sqlTime(now), sqlTime(now)],
  );
}

// ---------------------------------------------------------------- inside a transaction

/** Locks the rows in ascending id order (deadlock avoidance) and returns them. */
export async function lockAccounts(tx: Transaction, ids: readonly number[]): Promise<LedgerAccount[]> {
  const sorted = [...ids].sort((a, b) => a - b);
  const rows = (await tx.query(
    'SELECT ' +
      ACCOUNT_COLUMNS +
      ' FROM ov_ledger_accounts WHERE id IN (' +
      placeholders(sorted.length) +
      ') ORDER BY id FOR UPDATE',
    sorted,
  )) as AccountRow[];
  return rows.map(toAccount);
}

export interface NewTransaction {
  idempotencyKey: string;
  correlationId: string;
  category: TransactionCategory;
  actor: string;
  gross: number;
  tax: number;
  taxRuleId: string | null;
  reverses: number | null;
  memo: string | null;
}

/**
 * Writes the header, entries and balance caches; returns the new transaction id. The three statements are sent
 * together: FXServer resolves each await on its next 50 ms server frame, and oxmysql runs statements queued on one
 * connection in order, so batching costs one frame instead of one per statement (docs/reference/fxserver-apis.md).
 */
export async function writeTransaction(
  tx: Transaction,
  header: NewTransaction,
  entries: readonly LedgerEntry[],
  now: number,
): Promise<LedgerTransactionId> {
  const at = sqlTime(now);
  const balances = new Map(entries.map((e) => [e.account as number, e.balanceAfter as number]));
  const [inserted] = await Promise.all([
    tx.query(
      'INSERT INTO ov_ledger_transactions (idempotency_key, correlation_id, category, actor, gross, tax, tax_rule_id, reverses, memo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        header.idempotencyKey,
        header.correlationId,
        header.category,
        header.actor,
        header.gross,
        header.tax,
        header.taxRuleId,
        header.reverses,
        header.memo,
        at,
      ],
    ),
    tx.query(
      'INSERT INTO ov_ledger_entries (transaction_id, account_id, delta, balance_after) VALUES ' +
        entries
          .map(() => '((SELECT id FROM ov_ledger_transactions WHERE idempotency_key = ?), ?, ?, ?)')
          .join(', '),
      entries.flatMap((e) => [header.idempotencyKey, e.account, e.delta, e.balanceAfter]),
    ),
    tx.query(
      'UPDATE ov_ledger_accounts SET balance = CASE id ' +
        [...balances].map(() => 'WHEN ? THEN ?').join(' ') +
        ' END, updated_at = ? WHERE id IN (' +
        placeholders(balances.size) +
        ')',
      [...[...balances].flat(), at, ...balances.keys()],
    ),
  ]);
  return Number((inserted as { insertId: number }).insertId) as LedgerTransactionId;
}

// ---------------------------------------------------------------- reconciliation

export async function trialBalance(
  db: DbAdapter,
): Promise<Result<{ total: number; accounts: number }, DbFailure>> {
  const row = await db.single<{ total: number | null; accounts: number }>(
    'SELECT SUM(balance) AS total, COUNT(*) AS accounts FROM ov_ledger_accounts',
  );
  return row.ok
    ? ok({ total: Number(row.value?.total ?? 0), accounts: Number(row.value?.accounts ?? 0) })
    : row;
}

/** Accounts whose cached balance differs from the sum of their entries. */
export async function balanceMismatches(
  db: DbAdapter,
): Promise<Result<{ id: number; cached: number; actual: number }[], DbFailure>> {
  const rows = await db.query<{ id: number; balance: number; actual: number | null }>(
    'SELECT a.id, a.balance, SUM(e.delta) AS actual FROM ov_ledger_accounts a LEFT JOIN ov_ledger_entries e ON e.account_id = a.id GROUP BY a.id, a.balance HAVING a.balance <> COALESCE(SUM(e.delta), 0)',
  );
  return rows.ok
    ? ok(
        rows.value.map((r) => ({
          id: Number(r.id),
          cached: Number(r.balance),
          actual: Number(r.actual ?? 0),
        })),
      )
    : rows;
}

export async function accountById(
  db: DbAdapter,
  id: number,
): Promise<Result<LedgerAccount | null, DbFailure>> {
  const row = await db.single<AccountRow>(
    'SELECT ' + ACCOUNT_COLUMNS + ' FROM ov_ledger_accounts WHERE id = ?',
    [id],
  );
  return row.ok ? ok(row.value ? toAccount(row.value) : null) : row;
}

/**
 * Accounts newest first. `search`: digits match the account id, `kind:name` the owner, a bare word the kind. Only
 * fixed SQL reaches the query.
 */
export async function exploreAccounts(
  db: DbAdapter,
  q: { search: string | null; before: number | null; limit: number },
): Promise<Result<LedgerAccount[], DbFailure>> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (q.search !== null) {
    if (/^\d+$/.test(q.search)) where.push('id = ?');
    else if (q.search.includes(':')) where.push('owner = ?');
    else where.push('kind = ?');
    params.push(/^\d+$/.test(q.search) ? Number(q.search) : q.search);
  }
  if (q.before !== null) {
    where.push('id < ?');
    params.push(q.before);
  }
  const rows = await db.query<AccountRow>(
    'SELECT ' +
      ACCOUNT_COLUMNS +
      ' FROM ov_ledger_accounts' +
      (where.length ? ' WHERE ' + where.join(' AND ') : '') +
      ' ORDER BY id DESC LIMIT ?',
    [...params, q.limit],
  );
  return rows.ok ? ok(rows.value.map(toAccount)) : rows;
}

/** An account's statement: its entries newest first (`before` an entry id), each with its transaction. */
export async function statementOf(
  db: DbAdapter,
  q: { accountId: number; before: number | null; limit: number },
): Promise<Result<StatementLine[], DbFailure>> {
  const rows = await db.query<{
    entry_id: number;
    transaction_id: number;
    delta: number;
    balance_after: number;
    category: string;
    actor: string;
    gross: number;
    tax: number;
    tax_rule_id: string | null;
    reverses: number | null;
    memo: string | null;
    correlation_id: string;
    created_at: unknown;
    reversed_by: number | null;
  }>(
    'SELECT e.id AS entry_id, e.transaction_id, e.delta, e.balance_after, t.category, t.actor, t.gross, t.tax,' +
      ' t.tax_rule_id, t.reverses, t.memo, t.correlation_id, t.created_at,' +
      ' (SELECT r.id FROM ov_ledger_transactions r WHERE r.reverses = t.id) AS reversed_by' +
      ' FROM ov_ledger_entries e JOIN ov_ledger_transactions t ON t.id = e.transaction_id' +
      ' WHERE e.account_id = ?' +
      (q.before === null ? '' : ' AND e.id < ?') +
      ' ORDER BY e.id DESC LIMIT ?',
    q.before === null ? [q.accountId, q.limit] : [q.accountId, q.before, q.limit],
  );
  if (!rows.ok) return rows;
  const ids = [...new Set(rows.value.map((r) => Number(r.transaction_id)))];
  const others = new Map<number, StatementLine['others']>();
  if (ids.length > 0) {
    const legs = await db.query<{
      transaction_id: number;
      account_id: number;
      owner: string;
      kind: string;
      delta: number;
    }>(
      'SELECT e.transaction_id, e.account_id, a.owner, a.kind, e.delta FROM ov_ledger_entries e' +
        ' JOIN ov_ledger_accounts a ON a.id = e.account_id' +
        ' WHERE e.transaction_id IN (' +
        placeholders(ids.length) +
        ') AND e.account_id <> ? ORDER BY e.id',
      [...ids, q.accountId],
    );
    if (!legs.ok) return legs;
    for (const l of legs.value) {
      const list = others.get(Number(l.transaction_id)) ?? [];
      list.push({ accountId: Number(l.account_id), owner: l.owner, kind: l.kind, delta: Number(l.delta) });
      others.set(Number(l.transaction_id), list);
    }
  }
  return ok(
    rows.value.map((r) => ({
      entryId: Number(r.entry_id),
      transactionId: Number(r.transaction_id),
      category: r.category as TransactionCategory,
      delta: Number(r.delta),
      balanceAfter: Number(r.balance_after),
      gross: Number(r.gross),
      tax: Number(r.tax),
      taxRuleId: r.tax_rule_id,
      memo: r.memo,
      actor: r.actor,
      correlationId: r.correlation_id,
      reverses: r.reverses === null ? null : Number(r.reverses),
      reversedBy: r.reversed_by === null ? null : Number(r.reversed_by),
      others: others.get(Number(r.transaction_id)) ?? [],
      at: parseSqlTime(r.created_at) ?? 0,
    })),
  );
}
