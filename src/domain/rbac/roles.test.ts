import type { PermissionDefinition } from '@openv/contracts';
import { describe, expect, it } from 'vitest';
import { parseDuration } from '@openv/shared';
import { expandRoles, grantsOf, riskTierOf, type Role } from './roles.ts';

const roles = new Map<string, Role>([
  [
    'moderator',
    {
      name: 'moderator',
      label: 'Moderator',
      parent: null,
      grants: [{ pattern: 'admin.players.reports.read', effect: 'allow' }],
    },
  ],
  [
    'admin',
    {
      name: 'admin',
      label: 'Admin',
      parent: 'moderator',
      grants: [{ pattern: 'system.rbac.grants.manage', effect: 'allow' }],
    },
  ],
  ['owner', { name: 'owner', label: 'Owner', parent: 'admin', grants: [{ pattern: '*', effect: 'allow' }] }],
]);

describe('roles', () => {
  it('inherits parents once and skips unknown roles', () => {
    expect(expandRoles(['owner'], roles)).toEqual(['owner', 'admin', 'moderator']);
    expect(expandRoles(['admin', 'moderator', 'ghost'], roles)).toEqual(['admin', 'moderator']);
    expect(grantsOf(['admin'], roles).map((g) => g.pattern)).toEqual([
      'system.rbac.grants.manage',
      'admin.players.reports.read',
    ]);
  });

  it('rates patterns by the riskiest node they reach', () => {
    const declared: PermissionDefinition[] = [
      { node: 'admin.players.reports.read', label: '', description: '', riskTier: 'low' },
      { node: 'system.rbac.grants.manage', label: '', description: '', riskTier: 'critical' },
    ];
    expect(riskTierOf('admin.players.reports.read', declared)).toBe('low');
    expect(riskTierOf('system.rbac.grants.manage', declared)).toBe('critical');
    expect(riskTierOf('admin.players.*', declared)).toBe('critical');
    expect(riskTierOf('world.zones.edit.publish', declared)).toBeNull();
  });

  it('parses durations', () => {
    expect(parseDuration('30m')).toBe(1_800_000);
    expect(parseDuration('2d')).toBe(172_800_000);
    expect(parseDuration('never')).toBeNull();
    expect(parseDuration('soon')).toBeUndefined();
  });
});
