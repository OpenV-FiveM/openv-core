import type {
  LedgerAccount,
  LedgerAccountId,
  LedgerEntry,
  MinorUnits,
  Result,
  TransferFailure,
} from '@openv/contracts';
import { err, minorUnits, ok } from '@openv/shared';

/**
 * A reversal posts the exact opposite of every original entry, tax included, so the original stays untouched and the
 * books still balance. It obeys the normal rules: a frozen account, a payer without the money, or a `system_sink`
 * that would have to pay refuse it.
 */
export function planReversal(
  original: readonly Pick<LedgerEntry, 'account' | 'delta'>[],
  accounts: ReadonlyMap<LedgerAccountId, LedgerAccount>,
): Result<LedgerEntry[], TransferFailure> {
  if (original.length < 2) return err('invalid_reversal');
  const entries: LedgerEntry[] = [];
  for (const { account: id, delta } of original) {
    const account = accounts.get(id);
    if (!account) return err('unknown_account');
    if (account.frozen) return err('account_frozen');
    const reversed = minorUnits(-delta);
    const after = account.balance + reversed;
    if (reversed < 0) {
      if (account.kind === 'system_sink') return err('invalid_direction');
      if (account.kind !== 'system_mint' && after < -account.overdraftLimit) return err('insufficient_funds');
    }
    entries.push({ account: id, delta: reversed, balanceAfter: minorUnits(after) as MinorUnits });
  }
  return ok(entries);
}
