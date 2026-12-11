import type { MinorUnits, PrincipalType, TaxRule, TransactionCategory } from '@openv/contracts';
import { applyBasisPoints, minorUnits } from '@openv/shared';

/**
 * Picks the most specific enabled rule for (category, payer type, payee type) (docs/02-core-kernel-spec.md §3.4).
 * A rule naming both principal types beats one naming one, which beats a category-only rule. Ties are refused at
 * publish time by `findAmbiguousTaxRules`; if one slips through, the lowest id wins so the choice is deterministic.
 */
export function selectTaxRule(
  rules: readonly TaxRule[],
  category: TransactionCategory,
  payerType: PrincipalType,
  payeeType: PrincipalType,
): TaxRule | undefined {
  let best: TaxRule | undefined;
  let bestScore = -1;
  for (const rule of rules) {
    if (!rule.enabled || rule.category !== category) continue;
    if (rule.payerType !== undefined && rule.payerType !== payerType) continue;
    if (rule.payeeType !== undefined && rule.payeeType !== payeeType) continue;
    const score = (rule.payerType ? 1 : 0) + (rule.payeeType ? 1 : 0);
    if (score > bestScore || (score === bestScore && best !== undefined && rule.id < best.id)) {
      best = rule;
      bestScore = score;
    }
  }
  return best;
}

/**
 * `clamp(floor(gross × rateBps / 10 000), minTax, maxTax)`, never more than `gross`. Rounding favours the payer.
 */
export function computeTax(rule: TaxRule, gross: MinorUnits): MinorUnits {
  let tax: number = applyBasisPoints(gross, rule.rateBps);
  if (rule.minTax !== undefined) tax = Math.max(tax, rule.minTax);
  if (rule.maxTax !== undefined) tax = Math.min(tax, rule.maxTax);
  return minorUnits(Math.min(Math.max(tax, 0), gross));
}

/** Enabled rules that would tie for the same (category, payer type, payee type). Used to refuse a publish. */
export function findAmbiguousTaxRules(rules: readonly TaxRule[]): [TaxRule, TaxRule][] {
  const enabled = rules.filter((rule) => rule.enabled);
  const conflicts: [TaxRule, TaxRule][] = [];
  for (let i = 0; i < enabled.length; i++) {
    for (let j = i + 1; j < enabled.length; j++) {
      const a = enabled[i]!;
      const b = enabled[j]!;
      if (a.category === b.category && a.payerType === b.payerType && a.payeeType === b.payeeType) {
        conflicts.push([a, b]);
      }
    }
  }
  return conflicts;
}

/** Problems with a single rule's own values (bounds are also enforced by its config schema). */
export function validateTaxRule(rule: TaxRule): string[] {
  const problems: string[] = [];
  if (!Number.isInteger(rule.rateBps) || rule.rateBps < 0 || rule.rateBps > 10_000)
    problems.push('the tax rate must be between 0% and 100%');
  if (rule.minTax !== undefined && (!Number.isSafeInteger(rule.minTax) || rule.minTax < 0))
    problems.push('the smallest tax can’t be below zero');
  if (rule.maxTax !== undefined && (!Number.isSafeInteger(rule.maxTax) || rule.maxTax < 0))
    problems.push('the largest tax can’t be below zero');
  if (rule.minTax !== undefined && rule.maxTax !== undefined && rule.minTax > rule.maxTax)
    problems.push('the smallest tax is bigger than the largest tax');
  return problems;
}
