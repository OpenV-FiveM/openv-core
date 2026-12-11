import { ROLE_DEFAULTS, type PermissionDefinition, type RoleRecord } from '@openv/contracts';
import { describe, expect, it } from 'vitest';
import { changedPatterns, roleProblems, toRoles } from './roleRecords.ts';

const declared: PermissionDefinition[] = [
  { node: 'system.rbac.grants.manage', label: '', description: '', riskTier: 'critical' },
  { node: 'system.diagnostics.doctor.read', label: '', description: '', riskTier: 'low' },
  { node: 'players.staff.panel.open', label: '', description: '', riskTier: 'low' },
];
const seeds = () =>
  new Map<string, RoleRecord>(
    Object.entries(JSON.parse(JSON.stringify(ROLE_DEFAULTS)) as typeof ROLE_DEFAULTS),
  );
const withRole = (key: string, value: RoleRecord) => {
  const all = seeds();
  all.set(key, value);
  return all;
};
const helper: RoleRecord = {
  label: 'Helper',
  parent: 'moderator',
  enabled: true,
  grants: [{ pattern: 'system.diagnostics.doctor.read', effect: 'allow' }],
};

describe('roleProblems', () => {
  it('accepts the seed roles and a valid new role', () => {
    for (const [key, value] of seeds()) expect(roleProblems(key, value, seeds(), declared)).toEqual([]);
    expect(roleProblems('helper', helper, withRole('helper', helper), declared)).toEqual([]);
  });

  it('refuses a missing parent, a loop and a self parent', () => {
    const orphan = { ...helper, parent: 'nobody' };
    expect(roleProblems('helper', orphan, withRole('helper', orphan), declared)).toEqual([
      'parent role nobody does not exist',
    ]);
    const loop = { ...ROLE_DEFAULTS.moderator!, parent: 'owner' };
    expect(roleProblems('moderator', loop, withRole('moderator', loop), declared)).toContain(
      'inheriting owner makes a loop',
    );
    const self = { ...helper, parent: 'helper' };
    expect(roleProblems('helper', self, withRole('helper', self), declared)).toContain(
      'a role cannot inherit itself',
    );
  });

  it('keeps * on the owner only, and the owner enabled', () => {
    const greedy = { ...helper, grants: [{ pattern: '*', effect: 'allow' as const }] };
    expect(roleProblems('helper', greedy, withRole('helper', greedy), declared)).toEqual([
      'only the owner role may hold *',
    ]);
    const weak = { ...ROLE_DEFAULTS.owner!, enabled: false, grants: [] };
    expect(roleProblems('owner', weak, withRole('owner', weak), declared)).toEqual([
      'the owner role cannot be disabled',
      'the owner role must keep allow *',
    ]);
  });

  it('refuses undeclared nodes, duplicates and disabling a parent in use', () => {
    const bad = {
      ...helper,
      grants: [
        { pattern: 'system.nothing.here.read', effect: 'allow' as const },
        { pattern: 'players.staff.*', effect: 'allow' as const },
        { pattern: 'players.staff.*', effect: 'deny' as const },
      ],
    };
    expect(roleProblems('helper', bad, withRole('helper', bad), declared)).toEqual([
      'players.staff.* is listed more than once',
      'system.nothing.here.read is not a declared node',
    ]);
    const off = { ...ROLE_DEFAULTS.moderator!, enabled: false };
    expect(roleProblems('moderator', off, withRole('moderator', off), declared)).toEqual([
      'role admin still inherits this one',
    ]);
  });
});

describe('changedPatterns', () => {
  it('lists new allows and removed denies, inheritance included', () => {
    const before = withRole('helper', {
      ...helper,
      grants: [{ pattern: 'players.staff.*', effect: 'deny' }],
    });
    const after = withRole('helper', helper);
    expect(changedPatterns('helper', before, after)).toEqual([
      'system.diagnostics.doctor.read',
      'players.staff.*',
    ]);
    const reparented = withRole('helper', { ...helper, parent: 'admin' });
    expect(changedPatterns('helper', after, reparented)).toEqual(['system.rbac.grants.manage']);
    expect(changedPatterns('helper', after, withRole('helper', { ...helper, grants: [] }))).toEqual([]);
  });

  it('drops disabled roles from resolution', () => {
    const roles = toRoles(withRole('helper', { ...helper, enabled: false }));
    expect(roles.has('helper')).toBe(false);
    expect(roles.get('owner')?.grants).toEqual([{ pattern: '*', effect: 'allow' }]);
  });
});
