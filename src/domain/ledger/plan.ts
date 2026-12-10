import type {
  LedgerAccount,
  LedgerAccountId,
  LedgerEntry,
  MinorUnits,
  Result,
  TaxRule,
  TransferFailure,
  TransferRequest,
} from '@openv/contracts';
import { err, isMinorUnits, minorUnits, ok, principalType } from '@openv/shared';
import { computeTax, selectTaxRule } from './tax.ts';

/** The entries a transfer will write, computed before any I/O (docs/02-core-kernel-spec.md §3.3 step 1). */
export interface TransferPlan {
  entries: LedgerEntry[];
  gross: MinorUnits;
  net: MinorUnits;
  tax: MinorUnits;
  taxRuleId: string | null;
}

export interface PlanInput {
  request: TransferRequest;
  /** Current state of every account the transfer may touch (payer, payee, and the treasury of any matching rule). */
  accounts: ReadonlyMap<LedgerAccountId, LedgerAccount>;
  /** The published tax rules. */
  taxRules: readonly TaxRule[];
}

/**
 * Builds a balanced transfer: payer −gross, payee +net, treasury +tax, so the deltas always sum to zero.
 * Pure: the runtime calls it twice, once to fail fast from cache and once inside the transaction against locked rows.
 *
 * A tax rule whose treasury is the payer or the payee does not apply: the state does not tax itself.
 */
export function planTransfer({
  request,
  accounts,
  taxRules,
}: PlanInput): Result<TransferPlan, TransferFailure> {
  const { gross } = request;
  if (!isMinorUnits(gross) || gross <= 0) return err('invalid_amount');
  if (request.from === request.to) return err('same_account');
  if ((request.category === 'reversal') !== (request.reverses !== undefined)) return err('invalid_reversal');

  const payer = accounts.get(request.from);
  const payee = accounts.get(request.to);
  if (!payer || !payee) return err('unknown_account');
  if (payer.currency !== payee.currency) return err('currency_mismatch');
  if (payer.frozen || payee.frozen) return err('account_frozen');
  if (payer.kind === 'system_sink') return err('invalid_direction');

  let tax = minorUnits(0);
  let taxRuleId: string | null = null;
  let treasury: LedgerAccount | undefined;

  const rule = selectTaxRule(
    taxRules,
    request.category,
    principalType(payer.owner),
    principalType(payee.owner),
  );
  if (rule && rule.treasury !== payer.id && rule.treasury !== payee.id) {
    treasury = accounts.get(rule.treasury);
    if (!treasury) return err('unknown_account');
    if (treasury.currency !== payer.currency) return err('currency_mismatch');
    if (treasury.frozen) return err('account_frozen');
    tax = computeTax(rule, gross);
    taxRuleId = rule.id;
  }

  const payerAfter = payer.balance - gross;
  if (payer.kind !== 'system_mint' && payerAfter < -payer.overdraftLimit) return err('insufficient_funds');

  const net = minorUnits(gross - tax);
  const entries: LedgerEntry[] = [
    { account: payer.id, delta: minorUnits(-gross), balanceAfter: minorUnits(payerAfter) },
    { account: payee.id, delta: net, balanceAfter: minorUnits(payee.balance + net) },
  ];
  if (treasury && tax > 0) {
    entries.push({ account: treasury.id, delta: tax, balanceAfter: minorUnits(treasury.balance + tax) });
  }

  return ok({ entries, gross, net, tax, taxRuleId: tax > 0 ? taxRuleId : null });
}

/** The accounts a transfer may touch, in the ascending order rows must be locked in (deadlock avoidance). */
export function accountsToLock(request: TransferRequest, taxRules: readonly TaxRule[]): LedgerAccountId[] {
  const ids = new Set<LedgerAccountId>([request.from, request.to]);
  for (const rule of taxRules) if (rule.enabled && rule.category === request.category) ids.add(rule.treasury);
  return [...ids].sort((a, b) => a - b);
}

/** Sum of every delta; a valid transaction is always 0. */
export const entriesBalance = (entries: readonly LedgerEntry[]): number =>
  entries.reduce((sum, entry) => sum + entry.delta, 0);

/** Trial balance: the sum of all account balances. In a closed double-entry economy it is always 0. */
export const trialBalance = (balances: Iterable<MinorUnits>): number => {
  let total = 0;
  for (const balance of balances) total += balance;
  return total;
};
