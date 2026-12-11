import {
  ALL_PERMISSIONS,
  KERNEL_PERMISSIONS,
  RBAC_CONVARS,
  type CorrelationId,
  type GrantEffect,
  type PermissionDecision,
  type PrincipalId,
  type Result,
  type RbacFailure,
} from '@openv/contracts';
import { err, ok } from '@openv/shared';
import { canGrant, checkPermission, holdsPattern, type RbacSubject } from '../../domain/rbac/resolve.ts';
import { grantsOf, riskTierOf, type Role } from '../../domain/rbac/roles.ts';
import {
  accountExists,
  deleteMember,
  deleteOverride,
  deleteOverrideById,
  expiredOverrides,
  insertMember,
  overridesOfAccount,
  rolesOfAccount,
  upsertOverride,
  type StoredOverride,
} from '../db/rbac.ts';
import { kernel } from '../kernel.ts';
import { createLogger } from '../log.ts';
import { record } from '../telemetry/telemetry.ts';

// docs/02-core-kernel-spec.md §4. Roles are cached for the whole server, each account's subject (roles + overrides)
// is cached until something about that account changes (pattern: Framework-V permissions/managers/sessions.ts).

const log = createLogger('rbac');
const SELF = GetCurrentResourceName();
const SWEEP_EVERY_MS = 60_000;
const CONSOLE: RbacSubject = { isConsole: true, overrides: [], roleGrants: [] };

/** Who is acting: the server console, or a player's account. */
export type Actor = { console: true } | { console: false; accountId: number };
export const consoleActor: Actor = { console: true };
export const principalOf = (actor: Actor): PrincipalId =>
  actor.console ? 'system:console' : `account:${actor.accountId}`;

let roles = new Map<string, Role>();
const subjects = new Map<number, { roles: string[]; overrides: StoredOverride[] }>();
const maxCriticalOverrideMs =
  Math.max(
    1,
    GetConvarInt(RBAC_CONVARS.maxCriticalOverrideHours.name, RBAC_CONVARS.maxCriticalOverrideHours.default),
  ) * 3_600_000;

/** The enabled roles from the `rbac.roles` config records (runtime/rbac/roleRecords.ts). */
export function setRoles(next: Map<string, Role>): void {
  roles = next;
}

export const roleList = (): Role[] => [...roles.values()];

async function entryFor(accountId: number) {
  const cached = subjects.get(accountId);
  if (cached) return ok(cached);
  const [memberRoles, overrides] = await Promise.all([
    rolesOfAccount(kernel.db, accountId),
    overridesOfAccount(kernel.db, accountId),
  ]);
  if (!memberRoles.ok) return memberRoles;
  if (!overrides.ok) return overrides;
  const entry = { roles: memberRoles.value, overrides: overrides.value };
  subjects.set(accountId, entry);
  return ok(entry);
}

async function subjectOf(actor: Actor): Promise<Result<RbacSubject, RbacFailure>> {
  if (actor.console) return ok(CONSOLE);
  const entry = await entryFor(actor.accountId);
  if (!entry.ok) return err(entry.reason);
  return ok({
    isConsole: false,
    overrides: entry.value.overrides,
    roleGrants: grantsOf(entry.value.roles, roles),
  });
}

/** Denies (never throws) when the database can't be read. */
export async function check(actor: Actor, node: string): Promise<PermissionDecision> {
  const subject = await subjectOf(actor);
  if (!subject.ok) return { allowed: false, source: 'default_deny', matched: null };
  return checkPermission(subject.value, node, kernel.now());
}

/** Whether the actor holds the whole pattern (an allow covers it and no deny reaches into it). */
export async function holds(actor: Actor, pattern: string): Promise<boolean> {
  const subject = await subjectOf(actor);
  return subject.ok && holdsPattern(subject.value, pattern, kernel.now());
}

export async function describeAccount(accountId: number) {
  const entry = await entryFor(accountId);
  if (!entry.ok) return entry;
  return ok({ roles: entry.value.roles, overrides: entry.value.overrides });
}

const forget = (accountId: number) => subjects.delete(accountId);

/** Drops a cached subject, e.g. when the player leaves. */
export const forgetAccount = forget;

async function targetExists(accountId: number): Promise<RbacFailure | null> {
  const exists = await accountExists(kernel.db, accountId);
  if (!exists.ok) return exists.reason;
  return exists.value ? null : 'unknown_account';
}

export interface GrantInput {
  actor: Actor;
  accountId: number;
  pattern: string;
  effect: GrantEffect;
  /** ms from now, or null for never. */
  durationMs: number | null;
  reason: string;
  correlationId: CorrelationId;
}

export async function grant(input: GrantInput): Promise<Result<true, RbacFailure>> {
  if (input.pattern === '*') return err('reserved_pattern');
  const tier = riskTierOf(input.pattern, ALL_PERMISSIONS);
  if (tier === null) return err('unknown_node');
  const missing = await targetExists(input.accountId);
  if (missing) return err(missing);
  const subject = await subjectOf(input.actor);
  if (!subject.ok) return subject;

  const now = kernel.now();
  const expiresAt = input.durationMs === null ? null : now + input.durationMs;
  const refusal = canGrant(
    subject.value,
    { pattern: input.pattern, riskTier: tier, expiresAt, reason: input.reason },
    { maxCriticalOverrideMs },
    now,
  );
  if (refusal) return err(refusal);

  const saved = await upsertOverride(
    kernel.db,
    {
      accountId: input.accountId,
      pattern: input.pattern,
      effect: input.effect,
      expiresAt,
      grantedBy: principalOf(input.actor),
      reason: input.reason,
    },
    now,
  );
  if (!saved.ok) return err(saved.reason);
  forget(input.accountId);
  record('rbac:granted', {
    correlationId: input.correlationId,
    actor: principalOf(input.actor),
    subject: `account:${input.accountId}`,
    data: { pattern: input.pattern, effect: input.effect, expiresAt, riskTier: tier, reason: input.reason },
  });
  return ok(true);
}

export async function revoke(
  actor: Actor,
  accountId: number,
  pattern: string,
  reason: string,
  correlationId: CorrelationId,
): Promise<Result<true, RbacFailure>> {
  const subject = await subjectOf(actor);
  if (!subject.ok) return subject;
  const now = kernel.now();
  if (!checkPermission(subject.value, KERNEL_PERMISSIONS.rbacGrantsManage.node, now).allowed)
    return err('forbidden');
  if (!holdsPattern(subject.value, pattern, now)) return err('escalation');
  const deleted = await deleteOverride(kernel.db, accountId, pattern);
  if (!deleted.ok) return err(deleted.reason);
  if (deleted.value === 0) return err('not_found');
  forget(accountId);
  record('rbac:revoked', {
    correlationId,
    actor: principalOf(actor),
    subject: `account:${accountId}`,
    data: { pattern, reason },
  });
  return ok(true);
}

/** Assigning or removing a role needs `system.rbac.roles.assign` and every node the role (with parents) gives. */
export async function setRole(
  actor: Actor,
  accountId: number,
  role: string,
  member: boolean,
  correlationId: CorrelationId,
): Promise<Result<true, RbacFailure>> {
  if (!roles.has(role)) return err('unknown_role');
  const missing = await targetExists(accountId);
  if (missing) return err(missing);
  const subject = await subjectOf(actor);
  if (!subject.ok) return subject;
  const now = kernel.now();
  if (!checkPermission(subject.value, KERNEL_PERMISSIONS.rbacRolesAssign.node, now).allowed)
    return err('forbidden');
  if (
    !grantsOf([role], roles).every((g) => g.effect === 'deny' || holdsPattern(subject.value, g.pattern, now))
  ) {
    return err('escalation');
  }
  const changed = member
    ? await insertMember(kernel.db, accountId, role, principalOf(actor), now)
    : await deleteMember(kernel.db, accountId, role);
  if (!changed.ok) return err(changed.reason);
  if (changed.value === 0) return member ? ok(true) : err('not_found');
  forget(accountId);
  record(member ? 'rbac:roleAssigned' : 'rbac:roleRemoved', {
    correlationId,
    actor: principalOf(actor),
    subject: `account:${accountId}`,
    data: { role },
  });
  return ok(true);
}

async function sweep(): Promise<void> {
  if (kernel.state !== 'ready') return;
  const expired = await expiredOverrides(kernel.db, kernel.now());
  if (!expired.ok) return;
  for (const o of expired.value) {
    const deleted = await deleteOverrideById(kernel.db, o.id);
    if (!deleted.ok || deleted.value === 0) continue;
    forget(o.accountId);
    record('rbac:overrideExpired', {
      correlationId: kernel.newId() as CorrelationId,
      actor: 'system:rbac',
      subject: `account:${o.accountId}`,
      data: { pattern: o.pattern, effect: o.effect, grantedBy: o.grantedBy },
    });
  }
}

const timer = setInterval(
  () => void sweep().catch((error: unknown) => log.error('sweep failed', { error })),
  SWEEP_EVERY_MS,
);
kernel.teardown.track({ resource: SELF }, 'rbac: expiry sweep', () => clearInterval(timer));
