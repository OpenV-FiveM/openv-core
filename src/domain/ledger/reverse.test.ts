import type { LedgerAccount, LedgerAccountId, MinorUnits, PrincipalId } from '@openv/contracts';
import { describe, expect, it } from 'vitest';
import { entriesBalance } from './plan.ts';
import { planReversal } from './reverse.ts';

const account = (
  id: number,
  kind: LedgerAccount['kind'],
  balance: number,
  frozen = false,
): LedgerAccount => ({
  id: id as LedgerAccountId,
  owner: `account:${id}` as PrincipalId,
  kind,
  currency: 'USD' as LedgerAccount['currency'],
  balance: balance as MinorUnits,
  overdraftLimit: 0 as MinorUnits,
  frozen,
});
const entry = (id: number, delta: number) => ({ account: id as LedgerAccountId, delta: delta as MinorUnits });

describe('planReversal', () => {
  const original = [entry(1, -1000), entry(2, 917), entry(3, 83)];

  it('negates every entry, tax included, and stays balanced', () => {
    const accounts = new Map(
      [account(1, 'bank', 0), account(2, 'bank', 917), account(3, 'treasury', 83)].map((a) => [a.id, a]),
    );
    const result = planReversal(original, accounts);
    expect(result.ok && result.value.map((e) => [e.account, e.delta, e.balanceAfter])).toEqual([
      [1, 1000, 1000],
      [2, -917, 0],
      [3, -83, 0],
    ]);
    expect(result.ok && entriesBalance(result.value)).toBe(0);
  });

  it('refuses when the money is gone, an account is frozen, or a sink would pay', () => {
    const spent = new Map(
      [account(1, 'bank', 0), account(2, 'bank', 100), account(3, 'treasury', 83)].map((a) => [a.id, a]),
    );
    expect(planReversal(original, spent)).toMatchObject({ reason: 'insufficient_funds' });
    const frozen = new Map(
      [account(1, 'bank', 0, true), account(2, 'bank', 917), account(3, 'treasury', 83)].map((a) => [
        a.id,
        a,
      ]),
    );
    expect(planReversal(original, frozen)).toMatchObject({ reason: 'account_frozen' });
    const sink = new Map([account(1, 'bank', 0), account(2, 'system_sink', 500)].map((a) => [a.id, a]));
    expect(planReversal([entry(1, -500), entry(2, 500)], sink)).toMatchObject({
      reason: 'invalid_direction',
    });
    expect(planReversal([entry(1, -5)], sink)).toMatchObject({ reason: 'invalid_reversal' });
  });
});
