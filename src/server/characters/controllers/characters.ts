import { CHARACTER_RPCS, KERNEL_COMMANDS } from '@openv/contracts';
import { createOwn, deleteOwn, listOwn } from '../../../runtime/characters/characters.ts';
import { listCharacters } from '../../../runtime/db/characters.ts';
import { consoleCommand } from '../../../runtime/commands.ts';
import { kernel } from '../../../runtime/kernel.ts';
import { registerRpc } from '../../../runtime/rpc/server.ts';

registerRpc(CHARACTER_RPCS.list, (_input, ctx) => listOwn(ctx.accountId));
registerRpc(CHARACTER_RPCS.create, (input, ctx) =>
  createOwn(ctx.accountId, input, ctx.correlationId, ctx.sessionId),
);
registerRpc(CHARACTER_RPCS.delete, ({ id }, ctx) =>
  deleteOwn(ctx.accountId, id, ctx.correlationId, ctx.sessionId),
);

const day = (ms: number | null) => (ms === null ? '-' : new Date(ms).toISOString().slice(0, 10));

consoleCommand(KERNEL_COMMANDS.characters, async (args: string[]) => {
  const accountId = Number(args[0]);
  if (!Number.isInteger(accountId) || accountId <= 0) return console.log('usage: characters <account id>');
  const list = await listCharacters(kernel.db, accountId, true);
  if (!list.ok) return console.log(`failed: ${list.reason}`);
  if (list.value.length === 0) return console.log(`account ${accountId} has no characters`);
  for (const c of list.value)
    console.log(
      `#${String(c.id).padEnd(5)} state id ${String(c.stateId).padEnd(6)} ${`${c.firstName} ${c.lastName}`.padEnd(30)} ${c.dob} ${c.gender.padEnd(6)} played ${day(c.lastPlayedAt)}${c.deletedAt === null ? '' : `  (deleted ${day(c.deletedAt)})`}`,
    );
});
