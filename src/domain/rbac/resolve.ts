import {
  KERNEL_PERMISSIONS,
  PERMISSION_GRANT_PATTERN,
  PERMISSION_NODE_PATTERN,
  type PermissionDecision,
  type PermissionNode,
  type PersonalOverride,
  type RiskTier,
  type RoleGrant,
} from '@openv/contracts';

/** Everything RBAC needs to know about who is asking (docs/02-core-kernel-spec.md §4). */
export interface RbacSubject {
  /** Source 0, the server console: allowed everything, still recorded. */
  isConsole: boolean;
  overrides: readonly PersonalOverride[];
  /** Union of the grants of every role the account holds. */
  roleGrants: readonly RoleGrant[];
}

export const isValidNode = (node: string): node is PermissionNode => PERMISSION_NODE_PATTERN.test(node);
export const isValidGrantPattern = (pattern: string): boolean => PERMISSION_GRANT_PATTERN.test(pattern);

/** True if `pattern` (exact node, `prefix.*`, or `*`) covers `node`. */
export function patternMatches(pattern: string, node: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('.*')) return node.startsWith(pattern.slice(0, -1));
  return pattern === node;
}

/** True if every node `inner` can match is also matched by `outer`. */
export function patternCovers(outer: string, inner: string): boolean {
  if (outer === '*') return true;
  if (inner === '*') return false;
  if (!outer.endsWith('.*')) return outer === inner;
  return inner.startsWith(outer.slice(0, -1));
}

/** True if some node could be matched by both patterns. */
export const patternsOverlap = (a: string, b: string): boolean => patternCovers(a, b) || patternCovers(b, a);

export const isActive = (override: PersonalOverride, now: number): boolean =>
  override.expiresAt === null || override.expiresAt > now;

/**
 * Resolution order: console → personal deny → personal allow → role deny → role allow → default deny.
 * An invalid node is always denied.
 */
export function checkPermission(subject: RbacSubject, node: string, now: number): PermissionDecision {
  if (subject.isConsole) return { allowed: true, source: 'console', matched: null };
  if (!isValidNode(node)) return { allowed: false, source: 'default_deny', matched: null };

  const active = subject.overrides.filter((o) => isActive(o, now) && patternMatches(o.pattern, node));
  const personalDeny = active.find((o) => o.effect === 'deny');
  if (personalDeny) return { allowed: false, source: 'personal_deny', matched: personalDeny.pattern };
  const personalAllow = active.find((o) => o.effect === 'allow');
  if (personalAllow) return { allowed: true, source: 'personal_allow', matched: personalAllow.pattern };

  const roles = subject.roleGrants.filter((g) => patternMatches(g.pattern, node));
  const roleDeny = roles.find((g) => g.effect === 'deny');
  if (roleDeny) return { allowed: false, source: 'role_deny', matched: roleDeny.pattern };
  const roleAllow = roles.find((g) => g.effect === 'allow');
  if (roleAllow) return { allowed: true, source: 'role_allow', matched: roleAllow.pattern };

  return { allowed: false, source: 'default_deny', matched: null };
}

/**
 * True if the subject holds the whole of `pattern`: an allow covers it and no deny reaches into it. This is what
 * "holding the node you grant" means for wildcards.
 */
export function holdsPattern(subject: RbacSubject, pattern: string, now: number): boolean {
  if (subject.isConsole) return true;
  if (!pattern.endsWith('.*') && pattern !== '*') return checkPermission(subject, pattern, now).allowed;

  const overrides = subject.overrides.filter((o) => isActive(o, now));
  const denies = [
    ...overrides.filter((o) => o.effect === 'deny'),
    ...subject.roleGrants.filter((g) => g.effect === 'deny'),
  ];
  if (denies.some((d) => patternsOverlap(d.pattern, pattern))) return false;
  const allows = [
    ...overrides.filter((o) => o.effect === 'allow'),
    ...subject.roleGrants.filter((g) => g.effect === 'allow'),
  ];
  return allows.some((a) => patternCovers(a.pattern, pattern));
}

export const GRANTS_MANAGE_NODE = KERNEL_PERMISSIONS.rbacGrantsManage.node;
export const GRANTS_CRITICAL_NODE = KERNEL_PERMISSIONS.rbacGrantsCritical.node;

export interface GrantRequest {
  pattern: string;
  /** Highest risk tier among the nodes the pattern covers (from contracts). */
  riskTier: RiskTier;
  expiresAt: number | null;
  reason: string;
}

export interface GrantPolicy {
  /** Longest personal override of a critical node, unless the granter holds `system.rbac.grants.critical`. */
  maxCriticalOverrideMs: number;
}

export type GrantRefusal =
  | 'invalid_pattern'
  | 'forbidden'
  | 'escalation'
  | 'reason_required'
  | 'duration_exceeded'
  | 'already_expired';

/**
 * Whether `granter` may give (or revoke) a personal override (docs/02-core-kernel-spec.md §4.3): they need
 * `system.rbac.grants.manage` and must hold what they grant. Critical grants need a reason and are time-capped.
 */
export function canGrant(
  granter: RbacSubject,
  grant: GrantRequest,
  policy: GrantPolicy,
  now: number,
): GrantRefusal | null {
  if (!isValidGrantPattern(grant.pattern)) return 'invalid_pattern';
  if (grant.expiresAt !== null && grant.expiresAt <= now) return 'already_expired';
  if (!checkPermission(granter, GRANTS_MANAGE_NODE, now).allowed) return 'forbidden';
  if (!holdsPattern(granter, grant.pattern, now)) return 'escalation';
  if (grant.riskTier === 'critical') {
    if (grant.reason.trim().length === 0) return 'reason_required';
    const unlimited = checkPermission(granter, GRANTS_CRITICAL_NODE, now).allowed;
    if (!unlimited && (grant.expiresAt === null || grant.expiresAt - now > policy.maxCriticalOverrideMs)) {
      return 'duration_exceeded';
    }
  }
  return null;
}

/** Overrides whose expiry has passed; the runtime deletes them and records `rbac:overrideExpired`. */
export const expiredOverrides = <T extends PersonalOverride>(overrides: readonly T[], now: number): T[] =>
  overrides.filter((o) => !isActive(o, now));
