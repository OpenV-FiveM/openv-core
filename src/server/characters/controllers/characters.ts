import { CHARACTER_RPCS, KERNEL_COMMANDS } from '@openv/contracts';
import { err } from '@openv/shared';
import { createOwn, deleteOwn, listOwn } from '../../../runtime/characters/characters.ts';
import {
  deselect,
  isActiveCharacter,
  logout,
  playing,
  select,
  sourceOfStateId,
  spawn,
} from '../../../runtime/characters/play.ts';
import { runHook } from '../../../runtime/hooks/hooks.ts';
import { listCharacters } from '../../../runtime/db/characters.ts';
import { consoleCommand } from '../../../runtime/commands.ts';
import { kernel } from '../../../runtime/kernel.ts';
import { registerRpc } from '../../../runtime/rpc/server.ts';

registerRpc(CHARACTER_RPCS.list, (_input, ctx) => listOwn(ctx.accountId));
registerRpc(CHARACTER_RPCS.create, async (input, ctx) => {
  const created = await createOwn(ctx.accountId, input, ctx.correlationId, ctx.sessionId);
  if (created.ok)
    void runHook('openv-core', 'characters:created', [
      ctx.source,
      { ...created.value, accountId: ctx.accountId },
    ]);
  return created;
});
registerRpc(CHARACTER_RPCS.delete, ({ id }, ctx) =>
  isActiveCharacter(id) ? err('in_use') : deleteOwn(ctx.accountId, id, ctx.correlationId, ctx.sessionId),
);
registerRpc(CHARACTER_RPCS.select, ({ id }, ctx) => select(ctx.source, ctx.accountId, id));
registerRpc(CHARACTER_RPCS.deselect, (_input, ctx) => deselect(ctx.source));
registerRpc(CHARACTER_RPCS.spawn, ({ spawnPointId }, ctx) =>
  spawn(ctx.source, spawnPointId, ctx.correlationId),
);
registerRpc(CHARACTER_RPCS.logout, (_input, ctx) =>
  logout(ctx.source, 'logout', `account:${ctx.accountId}`, ctx.correlationId),
);

const day = (ms: number | null) => (ms === null ? '-' : new Date(ms).toISOString().slice(0, 10));

consoleCommand(KERNEL_COMMANDS.characters, async (args: string[]) => {
  if (args[0] === 'playing') {
    const list = playing();
    if (list.length === 0) return console.log('nobody is playing a character');
    for (const { source, character: c } of list)
      console.log(
        `player ${String(source).padEnd(4)} account ${String(c.accountId).padEnd(5)} #${String(c.id).padEnd(5)} state id ${String(c.stateId).padEnd(6)} ${c.firstName} ${c.lastName}`,
      );
    return;
  }
  const accountId = Number(args[0]);
  if (!Number.isInteger(accountId) || accountId <= 0)
    return console.log('usage: characters <account id> | characters playing');
  const list = await listCharacters(kernel.db, accountId, true);
  if (!list.ok) return console.log(`failed: ${list.reason}`);
  if (list.value.length === 0) return console.log(`account ${accountId} has no characters`);
  for (const c of list.value)
    console.log(
      `#${String(c.id).padEnd(5)} state id ${String(c.stateId).padEnd(6)} ${`${c.firstName} ${c.lastName}`.padEnd(30)} ${c.dob} ${c.gender.padEnd(6)} played ${day(c.lastPlayedAt)}${c.deletedAt === null ? '' : `  (deleted ${day(c.deletedAt)})`}`,
    );
});

const LOGOUT_USAGE = ['logout <server id>', 'logout state <state id>', 'logout all'];

async function logoutOne(source: number): Promise<void> {
  const result = await logout(source, 'kicked', 'system:console');
  console.log(result.ok ? `logged out player ${source}` : `player ${source}: ${result.reason}`);
}

consoleCommand(KERNEL_COMMANDS.logout, async (args: string[]) => {
  const [first, second] = args;
  if (first === 'all') {
    const everyone = playing();
    for (const { source } of everyone) await logout(source, 'kicked', 'system:console');
    return console.log(`logged out ${everyone.length} player(s)`);
  }
  if (first === 'state' && second && /^\d+$/.test(second)) {
    const source = sourceOfStateId(Number(second));
    if (source === null) return console.log('nobody is playing that state id');
    return logoutOne(source);
  }
  if (first && /^\d+$/.test(first)) return logoutOne(Number(first));
  for (const line of LOGOUT_USAGE) console.log(line);
});
