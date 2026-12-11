import { KERNEL_COMMANDS } from '@openv/contracts';
import { parseDuration } from '@openv/shared';
import { banDuration } from '../../../domain/access/bans.ts';
import { issueBan, liftBans, type BanTarget } from '../../../runtime/access/access.ts';
import { listBans } from '../../../runtime/db/bans.ts';
import { consoleCommand } from '../../../runtime/commands.ts';
import { kernel } from '../../../runtime/kernel.ts';

const BAN_USAGE = [
  'ban <account id> <duration|perm> <reason…>      duration like 30m, 12h, 7d, 2w',
  'ban identifier <value> <duration|perm> <reason…>  e.g. discord:123 or a hardware token',
];
const when = (ms: number | null) =>
  ms === null ? 'permanent' : new Date(ms).toISOString().replace('T', ' ').slice(0, 16);

consoleCommand(KERNEL_COMMANDS.ban, async (args: string[]) => {
  const byIdentifier = args[0] === 'identifier';
  const [who, length, ...words] = byIdentifier ? args.slice(1) : args;
  const duration = length ? banDuration(length, parseDuration) : undefined;
  const reason = words.join(' ').trim();
  const target: BanTarget | null = !who
    ? null
    : byIdentifier
      ? { identifier: who }
      : /^\d+$/.test(who)
        ? { accountId: Number(who) }
        : null;
  if (!target || duration === undefined || !reason) {
    for (const line of BAN_USAGE) console.log(line);
    return;
  }
  const result = await issueBan(target, duration, reason, 'system:console');
  if (!result.ok) return console.log(`refused: ${result.reason}`);
  console.log(
    `ban #${result.ban.id} until ${when(result.ban.expiresAt)}; dropped ${result.dropped} player(s)`,
  );
});

consoleCommand(KERNEL_COMMANDS.unban, async (args: string[]) => {
  const target =
    args[0] === 'account' && args[1] && /^\d+$/.test(args[1])
      ? { accountId: Number(args[1]) }
      : args[0] && /^#?\d+$/.test(args[0])
        ? { banId: Number(args[0].replace('#', '')) }
        : null;
  if (!target) return console.log('unban <ban id> | unban account <account id>');
  const result = await liftBans(target, 'system:console');
  if (!result.ok) return console.log(`failed: ${result.reason}`);
  console.log(
    result.ids.length ? `lifted ban ${result.ids.map((id) => `#${id}`).join(', ')}` : 'no active ban',
  );
});

consoleCommand(KERNEL_COMMANDS.bans, async (args: string[]) => {
  const accountId = args[0] && /^\d+$/.test(args[0]) ? Number(args[0]) : null;
  const list = await listBans(kernel.db, accountId, kernel.now());
  if (!list.ok) return console.log(`failed: ${list.reason}`);
  if (list.value.length === 0)
    return console.log(accountId === null ? 'no active bans' : 'no bans on that account');
  for (const b of list.value) {
    const state =
      b.revokedAt !== null
        ? ' (lifted)'
        : b.expiresAt !== null && b.expiresAt <= kernel.now()
          ? ' (ended)'
          : '';
    console.log(
      `#${String(b.id).padEnd(5)} account ${String(b.accountId ?? '-').padEnd(5)} until ${when(b.expiresAt).padEnd(16)} by ${b.issuedBy.padEnd(16)} ${b.reason}${state}`,
    );
  }
});
