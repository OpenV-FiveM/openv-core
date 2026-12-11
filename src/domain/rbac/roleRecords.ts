import {
  ROLE_NAME_PATTERN,
  type PermissionDefinition,
  type RoleGrant,
  type RoleRecord,
} from '@openv/contracts';
import { grantsOf, riskTierOf, type Role } from './roles.ts';

export const OWNER_ROLE = 'owner';

/** The enabled roles, as the resolver uses them. A disabled role gives nothing. */
export function toRoles(records: ReadonlyMap<string, RoleRecord>): Map<string, Role> {
  const roles = new Map<string, Role>();
  for (const [name, r] of records) {
    if (r.enabled) roles.set(name, { name, label: r.label, parent: r.parent, grants: [...r.grants] });
  }
  return roles;
}

/** Problems with publishing `key` as `value`, given every role after the publish (`all` includes `value`). */
export function roleProblems(
  key: string,
  value: RoleRecord,
  all: ReadonlyMap<string, RoleRecord>,
  declared: readonly PermissionDefinition[],
): string[] {
  const problems: string[] = [];
  if (!ROLE_NAME_PATTERN.test(key))
    problems.push(
      'the role name must be lowercase letters, digits or _, start with a letter, at most 32 long',
    );

  if (value.parent !== null) {
    const parent = all.get(value.parent);
    if (value.parent === key) problems.push('a role cannot inherit itself');
    else if (!parent) problems.push(`parent role ${value.parent} does not exist`);
    else if (value.enabled && !parent.enabled) problems.push(`parent role ${value.parent} is disabled`);
  }
  const seen = new Set<string>([key]);
  for (let at = value.parent; at !== null; at = all.get(at)?.parent ?? null) {
    if (seen.has(at)) {
      problems.push(`inheriting ${value.parent} makes a loop`);
      break;
    }
    seen.add(at);
  }
  if (!value.enabled) {
    for (const [name, r] of all)
      if (r.enabled && r.parent === key) problems.push(`role ${name} still inherits this one`);
  }

  const patterns = value.grants.map((g) => g.pattern);
  for (const twice of new Set(patterns.filter((p, i) => patterns.indexOf(p) !== i)))
    problems.push(`${twice} is listed more than once`);
  for (const g of value.grants) {
    if (g.pattern === '*' && key !== OWNER_ROLE) problems.push('only the owner role may hold *');
    else if (riskTierOf(g.pattern, declared) === null) problems.push(`${g.pattern} is not a declared node`);
  }
  if (key === OWNER_ROLE) {
    if (!value.enabled) problems.push('the owner role cannot be disabled');
    if (!value.grants.some((g) => g.pattern === '*' && g.effect === 'allow'))
      problems.push('the owner role must keep allow *');
  }
  return problems;
}

const id = (g: RoleGrant) => `${g.effect} ${g.pattern}`;

/**
 * Patterns whose effect on members of `key` changes when `before` becomes `after` (inheritance included): what a
 * publisher must hold themselves. A new allow gives the pattern; a removed deny gives it back.
 */
export function changedPatterns(
  key: string,
  before: ReadonlyMap<string, RoleRecord>,
  after: ReadonlyMap<string, RoleRecord>,
): string[] {
  const was = grantsOf([key], toRoles(before));
  const now = grantsOf([key], toRoles(after));
  const had = new Set(was.map(id));
  const has = new Set(now.map(id));
  const gained = now.filter((g) => g.effect === 'allow' && !had.has(id(g)));
  const undenied = was.filter((g) => g.effect === 'deny' && !has.has(id(g)));
  return [...new Set([...gained, ...undenied].map((g) => g.pattern))];
}
