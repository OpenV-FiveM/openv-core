import {
  DEFAULT_CURRENCY,
  LEDGER_ACCOUNT_KINDS,
  MEMO_REQUIRED_CATEGORIES,
  SYSTEM_LEDGER_ACCOUNTS,
  type CorrelationId,
  type LedgerAccount,
  type LedgerAccountId,
  type LedgerAccountKind,
  type LedgerEntry,
  type LedgerTransactionId,
  type PrincipalId,
  type Result,
  type TransferFailure,
  type TransferReceipt,
  type TransferRequest,
} from '@openv/contracts';
import { err, isPrincipalId, minorUnits, ok } from '@openv/shared';
import { accountsToLock, planTransfer } from '../../domain/ledger/plan.ts';
import { KeyedLock } from '../../domain/ledger/locks.ts';
import { planReversal } from '../../domain/ledger/reverse.ts';
import {
  accountsOf,
  findAccount,
  findTransaction,
  findTransactionByKey,
  insertAccount,
  isReversed,
  lockAccounts,
  writeTransaction,
  type StoredTransaction,
} from '../db/ledger.ts';
import { kernel } from '../kernel.ts';
import { createLogger } from '../log.ts';
import { record } from '../telemetry/telemetry.ts';
import { publishedTaxRules } from './taxes.ts';

// docs/02-core-kernel-spec.md §3. Money only moves here, in one database transaction per transfer.

const log = createLogger('ledger');

const taxRules = publishedTaxRules;
const accountLocks = new KeyedLock();

type Failure = TransferFailure;

const receiptOf = (stored: StoredTransaction): TransferReceipt => ({
  transactionId: stored.id,
  correlationId: stored.correlationId as CorrelationId,
  category: stored.category,
  gross: stored.gross,
  net: minorUnits(stored.gross - stored.tax),
  tax: stored.tax,
  taxRuleId: stored.taxRuleId,
  entries: stored.entries,
});

/** A retry with the same key returns the original receipt; a different request with a used key is a duplicate. */
function sameIntent(stored: StoredTransaction, request: TransferRequest): boolean {
  if (stored.category !== request.category || stored.gross !== request.gross) return false;
  if (request.reverses !== undefined) return stored.reverses === request.reverses;
  return stored.entries[0]?.account === request.from && stored.entries[1]?.account === request.to;
}

async function settleDbFailure(
  key: string,
  request: TransferRequest,
  failure: 'db_unavailable' | 'db_timeout_unknown' | 'db_error',
): Promise<Result<TransferReceipt, Failure>> {
  // A unique-key race (the same key committing elsewhere) surfaces as db_error: look before giving up.
  if (failure === 'db_error') {
    const existing = await findTransactionByKey(kernel.db, key);
    if (existing.ok && existing.value) {
      return sameIntent(existing.value, request) ? ok(receiptOf(existing.value)) : err('duplicate');
    }
  }
  return err(failure);
}

function recordCommitted(receipt: TransferReceipt, request: TransferRequest): void {
  const data = {
    transactionId: receipt.transactionId,
    category: receipt.category,
    gross: receipt.gross,
    net: receipt.net,
    tax: receipt.tax,
    entries: receipt.entries.map((e) => [e.account, e.delta]),
    ...(request.memo ? { memo: request.memo } : {}),
  };
  record('ledger:transferred', {
    correlationId: request.correlationId,
    actor: request.actor,
    subject: `transaction:${receipt.transactionId}`,
    data,
  });
  if (receipt.tax > 0) {
    record('ledger:taxed', {
      correlationId: request.correlationId,
      actor: request.actor,
      subject: `transaction:${receipt.transactionId}`,
      data: { taxRuleId: receipt.taxRuleId, tax: receipt.tax },
    });
  }
}

const isId = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) > 0;

export async function transfer(request: TransferRequest): Promise<Result<TransferReceipt, Failure>> {
  if (!isId(request.from) || !isId(request.to)) return err('unknown_account');
  if (MEMO_REQUIRED_CATEGORIES.includes(request.category) && !request.memo?.trim())
    return err('memo_required');
  if (request.category === 'reversal') return err('invalid_reversal');

  const existing = await findTransactionByKey(kernel.db, request.idempotencyKey);
  if (!existing.ok) return err(existing.reason);
  if (existing.value)
    return sameIntent(existing.value, request) ? ok(receiptOf(existing.value)) : err('duplicate');

  const rules = taxRules();
  let failure: TransferFailure | null = null;
  let receipt: TransferReceipt | null = null;
  const now = kernel.now();

  const committed = await accountLocks.run(accountsToLock(request, rules), () =>
    kernel.db.transaction(
      'ledger transfer',
      async (tx) => {
        const locked = await lockAccounts(tx, accountsToLock(request, rules));
        const plan = planTransfer({
          request,
          accounts: new Map(locked.map((a) => [a.id, a])),
          taxRules: rules,
        });
        if (!plan.ok) {
          failure = plan.reason;
          return false;
        }
        const id = await writeTransaction(
          tx,
          {
            idempotencyKey: request.idempotencyKey,
            correlationId: request.correlationId,
            category: request.category,
            actor: request.actor,
            gross: plan.value.gross,
            tax: plan.value.tax,
            taxRuleId: plan.value.taxRuleId,
            reverses: null,
            memo: request.memo?.slice(0, 255) ?? null,
          },
          plan.value.entries,
          now,
        );
        receipt = {
          transactionId: id,
          correlationId: request.correlationId,
          category: request.category,
          ...plan.value,
        };
        return true;
      },
      { correlationId: request.correlationId },
    ),
  );

  if (!committed.ok) return settleDbFailure(request.idempotencyKey, request, committed.reason);
  if (!committed.value || !receipt) return err(failure ?? 'db_error');
  recordCommitted(receipt, request);
  return ok(receipt);
}

export interface ReversalRequest {
  transactionId: LedgerTransactionId;
  idempotencyKey: string;
  correlationId: CorrelationId;
  actor: PrincipalId;
  memo: string;
}

export async function reverse(input: ReversalRequest): Promise<Result<TransferReceipt, Failure>> {
  if (!input.memo.trim()) return err('memo_required');
  if (!isId(input.transactionId)) return err('invalid_reversal');
  const original = await findTransaction(kernel.db, input.transactionId);
  if (!original.ok) return err(original.reason);
  if (!original.value || original.value.category === 'reversal') return err('invalid_reversal');
  const source = original.value;

  const request: TransferRequest = {
    from: source.entries[1]!.account,
    to: source.entries[0]!.account,
    gross: source.gross,
    category: 'reversal',
    idempotencyKey: input.idempotencyKey,
    correlationId: input.correlationId,
    actor: input.actor,
    memo: input.memo,
    reverses: source.id,
  };
  const existing = await findTransactionByKey(kernel.db, input.idempotencyKey);
  if (!existing.ok) return err(existing.reason);
  if (existing.value)
    return sameIntent(existing.value, request) ? ok(receiptOf(existing.value)) : err('duplicate');
  const reversed = await isReversed(kernel.db, source.id);
  if (!reversed.ok) return err(reversed.reason);
  if (reversed.value) return err('invalid_reversal', 'already reversed');

  let failure: TransferFailure | null = null;
  let entries: LedgerEntry[] | null = null;
  let id: LedgerTransactionId | null = null;
  const now = kernel.now();
  const committed = await accountLocks.run(
    source.entries.map((e) => e.account),
    () =>
      kernel.db.transaction(
        'ledger reversal',
        async (tx) => {
          const locked = await lockAccounts(
            tx,
            source.entries.map((e) => e.account),
          );
          const plan = planReversal(source.entries, new Map(locked.map((a) => [a.id, a])));
          if (!plan.ok) {
            failure = plan.reason;
            return false;
          }
          entries = plan.value;
          id = await writeTransaction(
            tx,
            {
              idempotencyKey: input.idempotencyKey,
              correlationId: input.correlationId,
              category: 'reversal',
              actor: input.actor,
              gross: source.gross,
              tax: source.tax,
              taxRuleId: source.taxRuleId,
              reverses: source.id,
              memo: input.memo.slice(0, 255),
            },
            plan.value,
            now,
          );
          return true;
        },
        { correlationId: input.correlationId },
      ),
  );

  if (!committed.ok) return settleDbFailure(input.idempotencyKey, request, committed.reason);
  if (!committed.value || !entries || id === null) return err(failure ?? 'db_error');
  const receipt: TransferReceipt = {
    transactionId: id,
    correlationId: input.correlationId,
    category: 'reversal',
    gross: source.gross,
    net: minorUnits(source.gross - source.tax),
    tax: source.tax,
    taxRuleId: source.taxRuleId,
    entries,
  };
  recordCommitted(receipt, request);
  return ok(receipt);
}

export type OpenFailure =
  | 'invalid_owner'
  | 'invalid_kind'
  | 'exists'
  | 'db_unavailable'
  | 'db_timeout_unknown'
  | 'db_error';

/** One account per owner and kind. */
export async function openAccount(
  owner: string,
  kind: string,
  actor: PrincipalId,
  correlationId: CorrelationId,
): Promise<Result<LedgerAccount, OpenFailure>> {
  if (!isPrincipalId(owner)) return err('invalid_owner');
  if (!(LEDGER_ACCOUNT_KINDS as readonly string[]).includes(kind)) return err('invalid_kind');
  const existing = await findAccount(kernel.db, owner, kind as LedgerAccountKind);
  if (!existing.ok) return err(existing.reason);
  if (existing.value) return err('exists');
  const inserted = await insertAccount(
    kernel.db,
    owner,
    kind as LedgerAccountKind,
    DEFAULT_CURRENCY,
    kernel.now(),
  );
  if (!inserted.ok) return err(inserted.reason);
  const opened = await findAccount(kernel.db, owner, kind as LedgerAccountKind);
  if (!opened.ok) return err(opened.reason);
  if (!opened.value) return err('db_error');
  record('ledger:accountOpened', {
    correlationId,
    actor,
    subject: `account:${opened.value.id}`,
    data: { owner, kind },
  });
  return ok(opened.value);
}

export const listAccounts = (owner: string) => accountsOf(kernel.db, owner);

export async function systemAccount(kind: 'system_mint' | 'system_sink'): Promise<LedgerAccountId | null> {
  const owner = SYSTEM_LEDGER_ACCOUNTS.find((a) => a.kind === kind)!.owner;
  const found = await findAccount(kernel.db, owner, kind);
  return found.ok && found.value ? found.value.id : null;
}

/** Creates the mint, sink and state treasury when missing. Called once at boot. */
export async function seedSystemAccounts(): Promise<boolean> {
  for (const { owner, kind } of SYSTEM_LEDGER_ACCOUNTS) {
    const opened = await openAccount(owner, kind, 'system:boot', kernel.newId() as CorrelationId);
    if (!opened.ok && opened.reason !== 'exists') {
      log.error('could not create a system account', { owner, kind, reason: opened.reason });
      return false;
    }
    if (opened.ok) log.info('created system account', { owner, kind, id: opened.value.id });
  }
  return true;
}
