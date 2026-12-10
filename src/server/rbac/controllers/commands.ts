import { KERNEL_COMMANDS, type CorrelationId, type GrantEffect } from '@openv/contracts';
import { parseDuration } from '../../../domain/rbac/roles.ts';
import { kernel } from '../../../runtime/kernel.ts';
import {
  check,
  consoleActor,
  describeAccount,
  grant,
  revoke,
  roleList,
  setRole,
} from '../../../runtime/rbac/rbac.ts';

/** A player's server id (while online) or `account:<id>`. */
function accountOf(target: string | undefined): number | null {
  if (!target) return null;
  const account = /^account:(\d+)$/.exec(target);
  if (account) return Number(account[1]);
  if (!/^\d+$/.test(target)) return null;
  return kernel.sessions.bySourceId(Number(target))?.account.id ?? null;
}

const cid = () => kernel.newId() as CorrelationId;
const say = (result: { ok: boolean; reason?: string }, done: string) =>
  console.log(result.ok ? done : `refused: ${result.reason}`);

const ROLE_USAGE = [
  'role list',
  'role add <server id | account:id> <role>',
  'role remove <server id | account:id> <role>',
];
const PERM_USAGE = [
  'perm list <server id | account:id>',
  'perm check <server id | account:id> <node>',
  'perm grant <server id | account:id> <pattern> <allow|deny> <30m|12h|7d|never> <reason…>',
  'perm revoke <server id | account:id> <pattern> <reason…>',
];

async function role(args: string[]): Promise<void> {
  const [verb, target, name] = args;
  if (verb === 'list') {
    for (const r of roleList()) {
      const nodes = r.grants.map((g) => (g.effect === 'deny' ? `-${g.pattern}` : g.pattern)).join(', ');
      console.log(
        `${r.name.padEnd(12)} ${r.parent ? `inherits ${r.parent}`.padEnd(20) : ''.padEnd(20)} ${nodes || '(no nodes)'}`,
      );
    }
    return;
  }
  const accountId = accountOf(target);
  if ((verb === 'add' || verb === 'remove') && name) {
    if (accountId === null)
      return console.log('unknown player; use their server id (see sessions) or account:<id>');
    const result = await setRole(consoleActor, accountId, name, verb === 'add', cid());
    return say(
      result,
      `${verb === 'add' ? 'added' : 'removed'} account ${accountId} ${verb === 'add' ? 'to' : 'from'} ${name}`,
    );
  }
  for (const line of ROLE_USAGE) console.log(line);
}

async function perm(args: string[]): Promise<void> {
  const [verb, target, pattern, ...rest] = args;
  const accountId = accountOf(target);
  if (verb && target && accountId === null) {
    return console.log('unknown player; use their server id (see sessions) or account:<id>');
  }
  if (verb === 'list' && accountId !== null) {
    const info = await describeAccount(accountId);
    if (!info.ok) return console.log(`failed: ${info.reason}`);
    console.log(`account ${accountId}: roles ${info.value.roles.join(', ') || '(none)'}`);
    for (const o of info.value.overrides) {
      const until = o.expiresAt === null ? 'never expires' : `until ${new Date(o.expiresAt).toISOString()}`;
      console.log(`  ${o.effect.padEnd(5)} ${o.pattern}  ${until}  by ${o.grantedBy}: ${o.reason}`);
    }
    return;
  }
  if (verb === 'check' && accountId !== null && pattern) {
    const decision = await check({ console: false, accountId }, pattern);
    return console.log(
      `${decision.allowed ? 'ALLOW' : 'DENY'} (${decision.source}${decision.matched ? `: ${decision.matched}` : ''})`,
    );
  }
  if (verb === 'grant' && accountId !== null && pattern) {
    const [effect, duration, ...reasonWords] = rest;
    const durationMs = duration === undefined ? undefined : parseDuration(duration);
    if ((effect !== 'allow' && effect !== 'deny') || durationMs === undefined) {
      return console.log(PERM_USAGE[2]);
    }
    const result = await grant({
      actor: consoleActor,
      accountId,
      pattern,
      effect: effect as GrantEffect,
      durationMs,
      reason: reasonWords.join(' '),
      correlationId: cid(),
    });
    return say(result, `${effect} ${pattern} for account ${accountId} (${duration})`);
  }
  if (verb === 'revoke' && accountId !== null && pattern) {
    return say(
      await revoke(consoleActor, accountId, pattern, rest.join(' '), cid()),
      `revoked ${pattern} from account ${accountId}`,
    );
  }
  for (const line of PERM_USAGE) console.log(line);
}

for (const [name, run] of [
  [KERNEL_COMMANDS.role, role],
  [KERNEL_COMMANDS.perm, perm],
] as const) {
  RegisterCommand(
    name,
    (source: number, args: string[]) => {
      if (source !== 0) return;
      run(args).catch((error: unknown) => console.error(`${name}: ${String(error)}`));
    },
    true,
  );
}
