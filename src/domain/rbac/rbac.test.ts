import type { PersonalOverride, RoleGrant } from '@openv/contracts';
import { describe, expect, it } from 'vitest';
import {
  canGrant,
  checkPermission,
  expiredOverrides,
  holdsPattern,
  isValidGrantPattern,
  patternCovers,
  type RbacSubject,
} from './resolve.ts';

const NOW = 1_000_000;
const allow = (pattern: string): RoleGrant => ({ pattern, effect: 'allow' });
const deny = (pattern: string): RoleGrant => ({ pattern, effect: 'deny' });
const override = (
  pattern: string,
  effect: 'allow' | 'deny',
  expiresAt: number | null = null,
): PersonalOverride => ({ pattern, effect, expiresAt });
const subject = (roleGrants: RoleGrant[], overrides: PersonalOverride[] = []): RbacSubject => ({
  isConsole: false,
  roleGrants,
  overrides,
});

describe('checkPermission', () => {
  it('defaults to deny and allows the console', () => {
    expect(checkPermission(subject([]), 'economy.ledger.accounts.freeze', NOW)).toEqual({
      allowed: false,
      source: 'default_deny',
      matched: null,
    });
    expect(
      checkPermission({ ...subject([]), isConsole: true }, 'economy.ledger.accounts.freeze', NOW).allowed,
    ).toBe(true);
  });

  it('matches exact nodes and trailing wildcards only', () => {
    const s = subject([allow('economy.ledger.*')]);
    expect(checkPermission(s, 'economy.ledger.accounts.freeze', NOW)).toMatchObject({
      allowed: true,
      matched: 'economy.ledger.*',
    });
    expect(checkPermission(s, 'economy.ledgers.accounts.freeze', NOW).allowed).toBe(false);
    expect(checkPermission(subject([allow('*')]), 'world.spatial.zones.publish', NOW).allowed).toBe(true);
  });

  it('applies personal deny > personal allow > role deny > role allow', () => {
    const node = 'economy.ledger.accounts.freeze';
    expect(checkPermission(subject([allow('economy.*'), deny(node)]), node, NOW).source).toBe('role_deny');
    expect(checkPermission(subject([deny(node)], [override(node, 'allow')]), node, NOW).source).toBe(
      'personal_allow',
    );
    expect(
      checkPermission(
        subject([allow('*')], [override('economy.*', 'deny'), override(node, 'allow')]),
        node,
        NOW,
      ).source,
    ).toBe('personal_deny');
  });

  it('ignores expired overrides', () => {
    const node = 'economy.ledger.accounts.freeze';
    const s = subject([], [override(node, 'allow', NOW)]);
    expect(checkPermission(s, node, NOW - 1).allowed).toBe(true);
    expect(checkPermission(s, node, NOW).allowed).toBe(false);
    expect(expiredOverrides(s.overrides, NOW)).toHaveLength(1);
  });

  it('denies malformed nodes', () => {
    expect(checkPermission(subject([allow('*')]), 'economy.ledger', NOW).allowed).toBe(false);
    expect(checkPermission(subject([allow('*')]), 'Economy.ledger.accounts.freeze', NOW).allowed).toBe(false);
  });
});

describe('patterns', () => {
  it('validates grant patterns', () => {
    for (const ok of [
      '*',
      'economy.*',
      'economy.ledger.*',
      'economy.ledger.accounts.*',
      'economy.ledger.accounts.freeze',
      'economy.taxRules.rules.publish',
    ]) {
      expect(isValidGrantPattern(ok), ok).toBe(true);
    }
    for (const bad of [
      'economy',
      'economy.ledger',
      '*.ledger',
      'economy.*.freeze',
      'a.b.c.d.*',
      'economy.ledger.accounts.freeze.*',
    ]) {
      expect(isValidGrantPattern(bad), bad).toBe(false);
    }
  });

  it('knows which patterns cover which', () => {
    expect(patternCovers('economy.*', 'economy.ledger.*')).toBe(true);
    expect(patternCovers('economy.ledger.*', 'economy.*')).toBe(false);
    expect(patternCovers('*', 'economy.*')).toBe(true);
    expect(patternCovers('economy.ledger.accounts.freeze', 'economy.ledger.accounts.freeze')).toBe(true);
  });
});

describe('grants', () => {
  const policy = { maxCriticalOverrideMs: 3_600_000 };
  const admin = subject([
    allow('system.rbac.grants.manage'),
    allow('economy.*'),
    deny('economy.ledger.accounts.mint'),
  ]);

  it('requires the manage node and no escalation', () => {
    const grant = {
      pattern: 'economy.ledger.accounts.freeze',
      riskTier: 'elevated' as const,
      expiresAt: null,
      reason: '',
    };
    expect(canGrant(admin, grant, policy, NOW)).toBeNull();
    expect(canGrant(subject([allow('economy.*')]), grant, policy, NOW)).toBe('forbidden');
    expect(canGrant(admin, { ...grant, pattern: 'world.spatial.zones.publish' }, policy, NOW)).toBe(
      'escalation',
    );
    expect(canGrant(admin, { ...grant, pattern: 'bad' }, policy, NOW)).toBe('invalid_pattern');
  });

  it('does not let a wildcard reach into something the granter is denied', () => {
    expect(holdsPattern(admin, 'economy.tax.*', NOW)).toBe(true);
    expect(holdsPattern(admin, 'economy.ledger.*', NOW)).toBe(false);
    expect(
      canGrant(
        admin,
        { pattern: 'economy.*', riskTier: 'critical', expiresAt: NOW + 1, reason: 'x' },
        policy,
        NOW,
      ),
    ).toBe('escalation');
  });

  it('requires a reason and caps the duration of critical grants', () => {
    const grant = {
      pattern: 'economy.tax.rules.publish',
      riskTier: 'critical' as const,
      expiresAt: NOW + 60_000,
      reason: 'tax week',
    };
    expect(canGrant(admin, grant, policy, NOW)).toBeNull();
    expect(canGrant(admin, { ...grant, reason: '  ' }, policy, NOW)).toBe('reason_required');
    expect(canGrant(admin, { ...grant, expiresAt: null }, policy, NOW)).toBe('duration_exceeded');
    expect(
      canGrant(admin, { ...grant, expiresAt: NOW + policy.maxCriticalOverrideMs + 1 }, policy, NOW),
    ).toBe('duration_exceeded');
    const owner = subject([...admin.roleGrants, allow('system.rbac.grants.critical')]);
    expect(canGrant(owner, { ...grant, expiresAt: null }, policy, NOW)).toBeNull();
    expect(canGrant(admin, { ...grant, expiresAt: NOW }, policy, NOW)).toBe('already_expired');
  });
});
