import type { PermissionDefinition, RiskTier, RoleGrant } from '@openv/contracts';
import { patternMatches } from './resolve.ts';

export interface Role {
  name: string;
  label: string;
  parent: string | null;
  grants: RoleGrant[];
}

/** The roles plus every ancestor, each once (Framework-V `permissions/services/groups.ts` expandGroups). */
export function expandRoles(names: readonly string[], roles: ReadonlyMap<string, Role>): string[] {
  const out = new Set<string>();
  for (const name of names) {
    let current: string | null = name;
    while (current !== null && !out.has(current)) {
      const role = roles.get(current);
      if (!role) break;
      out.add(current);
      current = role.parent;
    }
  }
  return [...out];
}

export const grantsOf = (names: readonly string[], roles: ReadonlyMap<string, Role>): RoleGrant[] =>
  expandRoles(names, roles).flatMap((name) => roles.get(name)?.grants ?? []);

const RANK: Record<RiskTier, number> = { low: 0, elevated: 1, critical: 2 };

/**
 * The highest risk tier a pattern reaches. An exact node must be declared (`null` otherwise); a wildcard that covers
 * no declared node yet counts as `critical`, because nodes added later could be.
 */
export function riskTierOf(pattern: string, declared: readonly PermissionDefinition[]): RiskTier | null {
  const covered = declared.filter((d) => patternMatches(pattern, d.node));
  if (covered.length === 0) return pattern === '*' || pattern.endsWith('.*') ? 'critical' : null;
  if (pattern.endsWith('.*') || pattern === '*') return 'critical';
  return covered.reduce<RiskTier>((max, d) => (RANK[d.riskTier] > RANK[max] ? d.riskTier : max), 'low');
}

/** `30m`, `12h`, `7d`, or `never` (null). `undefined` when it doesn't parse. */
export function parseDuration(text: string): number | null | undefined {
  if (text === 'never') return null;
  const match = /^(\d{1,4})([mhd])$/.exec(text);
  if (!match) return undefined;
  const unit = { m: 60_000, h: 3_600_000, d: 86_400_000 }[match[2] as 'm' | 'h' | 'd'];
  return Number(match[1]) * unit;
}
