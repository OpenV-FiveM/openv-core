import {
  KERNEL_CONFIG_NAMESPACES,
  KERNEL_PERMISSIONS,
  taxRulePayloadSchema,
  type LedgerAccountId,
  type TaxRule,
  type TaxRulePayload,
} from '@openv/contracts';
import { basisPoints, minorUnits } from '@openv/shared';
import { findAmbiguousTaxRules, validateTaxRule } from '../../domain/ledger/tax.ts';
import { registerNamespace } from '../config/config.ts';
import { accountById } from '../db/ledger.ts';
import { kernel } from '../kernel.ts';

// Tax rules are `economy.taxRules` config records (docs/02-core-kernel-spec.md §3.4). No defaults: no tax until an
// operator publishes a rule.

let rules: readonly TaxRule[] = [];

export const publishedTaxRules = (): readonly TaxRule[] => rules;

const toRule = (id: string, p: TaxRulePayload): TaxRule => ({
  id,
  category: p.category,
  ...(p.payerType === undefined ? {} : { payerType: p.payerType }),
  ...(p.payeeType === undefined ? {} : { payeeType: p.payeeType }),
  rateBps: basisPoints(p.rateBps),
  ...(p.minTax === undefined ? {} : { minTax: minorUnits(p.minTax) }),
  ...(p.maxTax === undefined ? {} : { maxTax: minorUnits(p.maxTax) }),
  treasury: p.treasury as LedgerAccountId,
  enabled: p.enabled,
});

registerNamespace<TaxRulePayload>({
  namespace: KERNEL_CONFIG_NAMESPACES.taxRules,
  schema: taxRulePayloadSchema,
  schemaVersion: 1,
  permission: KERNEL_PERMISSIONS.ledgerTaxesPublish.node,
  async validate(key, value, published) {
    const problems = validateTaxRule(toRule(key, value));
    const treasury = await accountById(kernel.db, value.treasury);
    if (!treasury.ok) problems.push(`could not check the treasury (${treasury.reason})`);
    else if (treasury.value?.kind !== 'treasury') problems.push('the account it pays into is not a treasury');
    const all = [...published].map(([id, p]) => toRule(id, p));
    for (const [a, b] of findAmbiguousTaxRules(all)) {
      if (a.id === key || b.id === key)
        problems.push(
          `tax rule “${a.id === key ? b.id : a.id}” already covers the same payments, payer and receiver`,
        );
    }
    return problems;
  },
  apply(values) {
    rules = [...values].map(([id, p]) => toRule(id, p));
  },
});
