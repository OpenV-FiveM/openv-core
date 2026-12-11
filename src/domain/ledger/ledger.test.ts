import type {
  CorrelationId,
  CurrencyCode,
  LedgerAccount,
  LedgerAccountId,
  LedgerAccountKind,
  PrincipalId,
  TaxRule,
  TransferRequest,
} from '@openv/contracts';
import { basisPoints, minorUnits } from '@openv/shared';
import { describe, expect, it } from 'vitest';
import { accountsToLock, entriesBalance, planTransfer, trialBalance } from './plan.ts';
import { computeTax, findAmbiguousTaxRules, selectTaxRule, validateTaxRule } from './tax.ts';

const USD = 'USD' as CurrencyCode;
const id = (n: number) => n as LedgerAccountId;

function account(
  n: number,
  owner: PrincipalId,
  kind: LedgerAccountKind,
  balance: number,
  extra: Partial<LedgerAccount> = {},
): LedgerAccount {
  return {
    id: id(n),
    owner,
    kind,
    currency: USD,
    balance: minorUnits(balance),
    overdraftLimit: minorUnits(0),
    frozen: false,
    ...extra,
  };
}

const MINT = account(1, 'system:mint', 'system_mint', 0);
const SINK = account(2, 'system:sink', 'system_sink', 0);
const TREASURY = account(3, 'government:state', 'treasury', 0);
const ALICE = account(10, 'character:1', 'bank', 10_000);
const BOB = account(11, 'character:2', 'bank', 500);
const SHOP = account(12, 'society:7', 'society', 0);

const accounts = new Map([MINT, SINK, TREASURY, ALICE, BOB, SHOP].map((a) => [a.id, a]));

const SALES_TAX: TaxRule = {
  id: 'sales',
  category: 'purchase.retail',
  rateBps: basisPoints(825),
  treasury: TREASURY.id,
  enabled: true,
};

function request(
  from: LedgerAccount,
  to: LedgerAccount,
  gross: number,
  extra: Partial<TransferRequest> = {},
): TransferRequest {
  return {
    from: from.id,
    to: to.id,
    gross: gross as TransferRequest['gross'],
    category: 'transfer.p2p',
    idempotencyKey: 'k',
    correlationId: '01HZZZZZZZZZZZZZZZZZZZZZZZ' as CorrelationId,
    actor: 'character:1',
    ...extra,
  };
}

const plan = (req: TransferRequest, rules: TaxRule[] = []) =>
  planTransfer({ request: req, accounts, taxRules: rules });

describe('planTransfer', () => {
  it('moves money between two accounts with balanced entries', () => {
    const result = plan(request(ALICE, BOB, 2_500));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.entries).toEqual([
      { account: ALICE.id, delta: -2_500, balanceAfter: 7_500 },
      { account: BOB.id, delta: 2_500, balanceAfter: 3_000 },
    ]);
    expect(result.value.tax).toBe(0);
    expect(result.value.taxRuleId).toBeNull();
    expect(entriesBalance(result.value.entries)).toBe(0);
  });

  it('rejects bad amounts and same-account transfers', () => {
    expect(plan(request(ALICE, BOB, 0))).toMatchObject({ ok: false, reason: 'invalid_amount' });
    expect(plan(request(ALICE, BOB, -5))).toMatchObject({ ok: false, reason: 'invalid_amount' });
    expect(plan(request(ALICE, BOB, 1.5))).toMatchObject({ ok: false, reason: 'invalid_amount' });
    expect(plan(request(ALICE, BOB, Number.MAX_SAFE_INTEGER + 2))).toMatchObject({
      ok: false,
      reason: 'invalid_amount',
    });
    expect(plan(request(ALICE, ALICE, 5))).toMatchObject({ ok: false, reason: 'same_account' });
  });

  it('enforces balance and overdraft', () => {
    expect(plan(request(BOB, ALICE, 501))).toMatchObject({ ok: false, reason: 'insufficient_funds' });
    expect(plan(request(BOB, ALICE, 500)).ok).toBe(true);
    const withOverdraft = new Map(accounts);
    withOverdraft.set(BOB.id, { ...BOB, overdraftLimit: minorUnits(100) });
    expect(
      planTransfer({ request: request(BOB, ALICE, 600), accounts: withOverdraft, taxRules: [] }).ok,
    ).toBe(true);
    expect(
      planTransfer({ request: request(BOB, ALICE, 601), accounts: withOverdraft, taxRules: [] }).ok,
    ).toBe(false);
  });

  it('lets the mint go negative and never lets the sink pay', () => {
    const minted = plan(request(MINT, ALICE, 1_000_000, { category: 'mint.admin' }));
    expect(minted.ok && minted.value.entries[0]!.balanceAfter).toBe(-1_000_000);
    expect(plan(request(SINK, ALICE, 1))).toMatchObject({ ok: false, reason: 'invalid_direction' });
    expect(plan(request(ALICE, SINK, 1, { category: 'sink.admin' })).ok).toBe(true);
  });

  it('refuses frozen, unknown and mixed-currency accounts', () => {
    const map = new Map(accounts);
    map.set(BOB.id, { ...BOB, frozen: true });
    expect(planTransfer({ request: request(ALICE, BOB, 1), accounts: map, taxRules: [] })).toMatchObject({
      reason: 'account_frozen',
    });
    expect(plan({ ...request(ALICE, BOB, 1), to: id(999) })).toMatchObject({ reason: 'unknown_account' });
    map.set(BOB.id, { ...BOB, currency: 'EUR' as CurrencyCode });
    expect(planTransfer({ request: request(ALICE, BOB, 1), accounts: map, taxRules: [] })).toMatchObject({
      reason: 'currency_mismatch',
    });
  });

  it('requires reversal and reverses to go together', () => {
    expect(plan(request(BOB, ALICE, 1, { category: 'reversal' }))).toMatchObject({
      reason: 'invalid_reversal',
    });
    expect(plan(request(BOB, ALICE, 1, { reverses: 5 as never }))).toMatchObject({
      reason: 'invalid_reversal',
    });
    expect(plan(request(BOB, ALICE, 1, { category: 'reversal', reverses: 5 as never })).ok).toBe(true);
  });

  it('splits tax into the treasury inside the same transaction, rounding in favour of the payer', () => {
    const result = plan(request(ALICE, SHOP, 999, { category: 'purchase.retail' }), [SALES_TAX]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 999 × 8.25 % = 82.4175 → 82
    expect(result.value).toMatchObject({ gross: 999, tax: 82, net: 917, taxRuleId: 'sales' });
    expect(result.value.entries).toEqual([
      { account: ALICE.id, delta: -999, balanceAfter: 9_001 },
      { account: SHOP.id, delta: 917, balanceAfter: 917 },
      { account: TREASURY.id, delta: 82, balanceAfter: 82 },
    ]);
    expect(entriesBalance(result.value.entries)).toBe(0);
  });

  it('does not tax when the rule is for another category, rounds to zero, or the treasury is a party', () => {
    expect(plan(request(ALICE, SHOP, 999), [SALES_TAX])).toMatchObject({ ok: true, value: { tax: 0 } });
    const tiny = plan(request(ALICE, SHOP, 12, { category: 'purchase.retail' }), [SALES_TAX]);
    expect(tiny).toMatchObject({ ok: true, value: { tax: 0, net: 12, taxRuleId: null } });
    if (tiny.ok) expect(tiny.value.entries).toHaveLength(2);
    expect(plan(request(ALICE, TREASURY, 1_000, { category: 'purchase.retail' }), [SALES_TAX])).toMatchObject(
      {
        ok: true,
        value: { tax: 0, net: 1_000 },
      },
    );
  });

  it('keeps every plan balanced and the economy closed', () => {
    const map = new Map(accounts);
    const rules = [
      SALES_TAX,
      {
        ...SALES_TAX,
        id: 'p2p',
        category: 'transfer.p2p' as const,
        rateBps: basisPoints(150),
        minTax: minorUnits(1),
      },
    ];
    let seed = 42;
    const rand = (n: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) % n;
    const parties = [MINT, ALICE, BOB, SHOP];
    for (let i = 0; i < 2_000; i++) {
      const from = parties[rand(parties.length)]!;
      const to = parties[rand(parties.length)]!;
      const category = (['transfer.p2p', 'purchase.retail'] as const)[rand(2)]!;
      const result = planTransfer({
        request: request(map.get(from.id)!, map.get(to.id)!, 1 + rand(5_000), { category }),
        accounts: map,
        taxRules: rules,
      });
      if (!result.ok) continue;
      expect(entriesBalance(result.value.entries)).toBe(0);
      for (const entry of result.value.entries)
        map.set(entry.account, { ...map.get(entry.account)!, balance: entry.balanceAfter });
    }
    const opening = trialBalance([...accounts.values()].map((a) => a.balance));
    expect(trialBalance([...map.values()].map((a) => a.balance))).toBe(opening);
    for (const a of map.values()) if (a.kind !== 'system_mint') expect(a.balance).toBeGreaterThanOrEqual(0);
  });
});

describe('tax rules', () => {
  const rule = (extra: Partial<TaxRule>): TaxRule => ({ ...SALES_TAX, ...extra });

  it('prefers the most specific matching rule', () => {
    const rules = [
      rule({ id: 'any' }),
      rule({ id: 'payer', payerType: 'character' }),
      rule({ id: 'both', payerType: 'character', payeeType: 'society' }),
      rule({ id: 'off', payerType: 'character', payeeType: 'society', enabled: false }),
    ];
    expect(selectTaxRule(rules, 'purchase.retail', 'character', 'society')?.id).toBe('both');
    expect(selectTaxRule(rules, 'purchase.retail', 'character', 'character')?.id).toBe('payer');
    expect(selectTaxRule(rules, 'purchase.retail', 'society', 'character')?.id).toBe('any');
    expect(selectTaxRule(rules, 'payroll.wage', 'society', 'character')).toBeUndefined();
  });

  it('clamps to min/max and never exceeds gross', () => {
    expect(computeTax(rule({ minTax: minorUnits(50) }), minorUnits(100))).toBe(50);
    expect(computeTax(rule({ maxTax: minorUnits(10) }), minorUnits(10_000))).toBe(10);
    expect(computeTax(rule({ minTax: minorUnits(50) }), minorUnits(20))).toBe(20);
    expect(computeTax(rule({ rateBps: basisPoints(10_000) }), minorUnits(77))).toBe(77);
  });

  it('finds ambiguous and invalid rules', () => {
    expect(
      findAmbiguousTaxRules([rule({ id: 'a' }), rule({ id: 'b' }), rule({ id: 'c', payerType: 'society' })]),
    ).toHaveLength(1);
    expect(validateTaxRule(rule({ minTax: minorUnits(5), maxTax: minorUnits(1) }))).toEqual([
      'the smallest tax is bigger than the largest tax',
    ]);
    expect(validateTaxRule(SALES_TAX)).toEqual([]);
  });

  it('locks accounts in ascending order, including possible treasuries', () => {
    expect(accountsToLock(request(SHOP, ALICE, 1, { category: 'purchase.retail' }), [SALES_TAX])).toEqual([
      3, 10, 12,
    ]);
    expect(accountsToLock(request(SHOP, ALICE, 1), [SALES_TAX])).toEqual([10, 12]);
  });
});
