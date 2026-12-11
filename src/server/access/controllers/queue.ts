import { KERNEL_COMMANDS } from '@openv/contracts';
import { formatQueueTime } from '../../../domain/access/queue.ts';
import {
  closeQueue,
  maybeCloseForRestart,
  openQueue,
  queueState,
  setTemporaryPriority,
} from '../../../runtime/access/queue.ts';
import { consoleCommand } from '../../../runtime/commands.ts';
import { onServerEvent } from '../../../runtime/events.ts';
import { kernel } from '../../../runtime/kernel.ts';

onServerEvent('txAdmin:events:scheduledRestart', (secondsRemaining) =>
  maybeCloseForRestart(secondsRemaining),
);

const USAGE = [
  'queue                                 who is waiting, slots and held slots',
  'queue close [message…]                refuse new connections and empty the queue',
  'queue open',
  'queue prio <account id> <amount>      temporary priority until they next get in (0 removes it)',
];

consoleCommand(KERNEL_COMMANDS.queue, (args: string[]) => {
  const [verb, ...rest] = args;
  if (!verb) {
    const s = queueState();
    console.log(
      `queue ${s.closed ? 'CLOSED' : 'open'}: ${s.players}/${s.cap} players, ${s.held} slot(s) held, ${s.waiting.length} waiting`,
    );
    s.waiting.forEach((w, i) =>
      console.log(
        `  ${String(i + 1).padEnd(3)} ${w.name.padEnd(24)} account ${String(w.accountId).padEnd(5)} priority ${String(w.priority).padEnd(4)} waiting ${formatQueueTime(kernel.now() - w.startedAt)}`,
      ),
    );
    return;
  }
  if (verb === 'close')
    return console.log(`queue closed; sent ${closeQueue(rest.join(' ') || undefined)} away`);
  if (verb === 'open') {
    openQueue();
    return console.log('queue open');
  }
  if (verb === 'prio' && rest[0] && /^\d+$/.test(rest[0]) && rest[1] && /^\d+$/.test(rest[1])) {
    setTemporaryPriority(Number(rest[0]), Math.min(1000, Number(rest[1])));
    return console.log(`account ${rest[0]}: temporary priority ${rest[1]}`);
  }
  for (const line of USAGE) console.log(line);
});
