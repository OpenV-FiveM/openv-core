import { KERNEL_COMMANDS, KERNEL_RPCS } from '@openv/contracts';
import { getBug, listBugs } from '../../../runtime/db/bugs.ts';
import { consoleCommand } from '../../../runtime/commands.ts';
import { kernel } from '../../../runtime/kernel.ts';
import { registerRpc } from '../../../runtime/rpc/server.ts';
import { fileBug } from '../services/bug.ts';

registerRpc(KERNEL_RPCS.reportBug, async ({ description }, ctx) => {
  const id = await fileBug(description.trim(), ctx);
  if (id === null) throw new Error('bug report could not be stored');
  return { id };
});

const when = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

consoleCommand(KERNEL_COMMANDS.bugs, async (args: string[]) => {
  const arg = args[0];
  if (arg && /^#?\d+$/.test(arg) && !args[1]) {
    const shown = await getBug(kernel.db, Number(arg.replace('#', '')));
    if (!shown.ok) return console.log(`failed: ${shown.reason}`);
    if (!shown.value) return console.log(`no bug report ${arg}`);
    const b = shown.value;
    console.log(`bug #${b.id}  ${when(b.createdAt)} UTC  account ${b.accountId}  session ${b.sessionId}`);
    console.log(`  correlation ${b.correlationId}  (more: ${KERNEL_COMMANDS.events} ${b.correlationId})`);
    console.log(`  "${b.description}"`);
    console.log(b.snapshot);
    return;
  }
  const count = Math.min(Number(args[0]) || 20, 200);
  const list = await listBugs(kernel.db, count);
  if (!list.ok) return console.log(`failed: ${list.reason}`);
  if (list.value.length === 0) return console.log('no bug reports');
  for (const b of list.value) {
    const text = b.description.length > 70 ? b.description.slice(0, 69) + '…' : b.description;
    console.log(
      `#${String(b.id).padEnd(5)} ${when(b.createdAt)}  account ${String(b.accountId).padEnd(5)} ${text}`,
    );
  }
  console.log(`show one: ${KERNEL_COMMANDS.bugs} <number>`);
});
