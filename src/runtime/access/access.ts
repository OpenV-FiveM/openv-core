import {
  ACCESS_RULE_DEFAULTS,
  ACCESS_RULES_KEY,
  accessRulesSchema,
  BAN_REASON_MAX,
  KERNEL_CONFIG_NAMESPACES,
  KERNEL_PERMISSIONS,
  type AccessRules,
  type Ban,
  type CorrelationId,
  type PrincipalId,
} from '@openv/contracts';
import { banMessage } from '../../domain/access/bans.ts';
import type { PlayerIds } from '../../domain/session/identifiers.ts';
import { accountValues, findActiveBan, insertBan, revokeBans } from '../db/bans.ts';
import { registerNamespace } from '../config/config.ts';
import { kernel } from '../kernel.ts';
import { createLogger } from '../log.ts';
import { check } from '../rbac/rbac.ts';
import { record } from '../telemetry/telemetry.ts';

// docs/reference/access.md. Pattern: Framework-V `fv-core/src/server/identity/{controllers/connect,services/bans}.ts`.

const log = createLogger('access');
let rules: AccessRules = ACCESS_RULE_DEFAULTS;

registerNamespace<AccessRules>({
  namespace: KERNEL_CONFIG_NAMESPACES.access,
  schema: accessRulesSchema,
  schemaVersion: 1,
  permission: KERNEL_PERMISSIONS.accessRulesPublish.node,
  defaults: { [ACCESS_RULES_KEY]: ACCESS_RULE_DEFAULTS },
  validate: (key) => (key === ACCESS_RULES_KEY ? [] : [`the only key is "${ACCESS_RULES_KEY}"`]),
  apply(values) {
    rules = (values.get(ACCESS_RULES_KEY) as AccessRules | undefined) ?? ACCESS_RULE_DEFAULTS;
  },
});

export const NOT_WHITELISTED = 'This server is whitelisted, and your account is not on the list.';

function refused(
  ids: PlayerIds,
  name: string,
  reason: string,
  correlationId: CorrelationId,
  banId?: number,
): void {
  record('access:refused', {
    correlationId,
    actor: null,
    subject: ids.license,
    data: { name, reason, ...(banId === undefined ? {} : { banId }) },
  });
}

/** A ban message if any identifier or token is banned; null to let them on; `unavailable` if unknown. */
export async function banCheck(
  ids: PlayerIds,
  name: string,
  correlationId: CorrelationId,
): Promise<string | null | 'unavailable'> {
  const ban = await findActiveBan(kernel.db, [...ids.identifiers, ...ids.tokens], kernel.now());
  if (!ban.ok) {
    log.error('ban check failed', { reason: ban.reason, correlationId });
    return 'unavailable';
  }
  if (!ban.value) return null;
  refused(ids, name, 'banned', correlationId, ban.value.id);
  return banMessage(ban.value);
}

/** True when the whitelist is off or the account holds the join node. */
export async function whitelistAllows(
  accountId: number,
  ids: PlayerIds,
  name: string,
  correlationId: CorrelationId,
): Promise<boolean> {
  if (!rules.whitelist) return true;
  if ((await check({ console: false, accountId }, KERNEL_PERMISSIONS.accessJoin.node)).allowed) return true;
  refused(ids, name, 'whitelist', correlationId);
  return false;
}

export type BanTarget = { accountId: number } | { identifier: string };

/** Bans an account (every identifier and token it has used) or one raw identifier; drops matching players online. */
export async function issueBan(
  target: BanTarget,
  durationMs: number | null,
  reason: string,
  issuedBy: PrincipalId,
): Promise<{ ok: true; ban: Ban; dropped: number } | { ok: false; reason: string }> {
  const correlationId = kernel.newId() as CorrelationId;
  const values =
    'identifier' in target
      ? { ok: true as const, value: [target.identifier] }
      : await accountValues(kernel.db, target.accountId);
  if (!values.ok) return { ok: false, reason: values.reason };
  if (values.value.length === 0) return { ok: false, reason: 'no_identifiers' };
  const now = kernel.now();
  const ban = {
    accountId: 'accountId' in target ? target.accountId : null,
    reason: reason.slice(0, BAN_REASON_MAX),
    issuedBy,
    expiresAt: durationMs === null ? null : now + durationMs,
  };
  const id = await insertBan(kernel.db, { ...ban, values: values.value, correlationId, now });
  if (!id.ok) return { ok: false, reason: id.reason };
  const issued: Ban = { id: id.value, ...ban, createdAt: now, revokedAt: null };
  record('access:banned', {
    correlationId,
    actor: issuedBy,
    subject: ban.accountId === null ? values.value[0]! : `account:${ban.accountId}`,
    data: { banId: id.value, reason: ban.reason, expiresAt: ban.expiresAt, identifiers: values.value.length },
  });

  const banned = new Set(values.value);
  let dropped = 0;
  for (const session of kernel.sessions.list()) {
    const live = [...getPlayerIdentifiers(session.source), ...getPlayerTokens(session.source)];
    const hit = session.account.id === ban.accountId || live.some((v) => banned.has(String(v)));
    if (!hit || session.state === 'dropping' || session.state === 'closed') continue;
    DropPlayer(String(session.source), banMessage(issued));
    dropped += 1;
  }
  return { ok: true, ban: issued, dropped };
}

export async function liftBans(
  target: { banId: number } | { accountId: number },
  revokedBy: PrincipalId,
): Promise<{ ok: true; ids: number[] } | { ok: false; reason: string }> {
  const lifted = await revokeBans(kernel.db, target, revokedBy, kernel.now());
  if (!lifted.ok) return { ok: false, reason: lifted.reason };
  if (lifted.value.length > 0)
    record('access:unbanned', {
      correlationId: kernel.newId() as CorrelationId,
      actor: revokedBy,
      subject: 'accountId' in target ? `account:${target.accountId}` : `ban:${target.banId}`,
      data: { banIds: lifted.value },
    });
  return { ok: true, ids: lifted.value };
}
