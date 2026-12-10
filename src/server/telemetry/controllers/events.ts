import { consoleCommand } from '../../../runtime/commands.ts';
import { KERNEL_COMMANDS, TELEMETRY_EVENTS, TELEMETRY_STREAMS, ULID_PATTERN } from '@openv/contracts';
import { recentEvents, type EventFilter } from '../../../runtime/db/telemetry.ts';
import { kernel } from '../../../runtime/kernel.ts';
import { flush } from '../../../runtime/telemetry/telemetry.ts';

function filterOf(text: string | undefined): EventFilter {
  if (!text) return null;
  if (ULID_PATTERN.test(text)) return { by: 'correlation_id', value: text };
  if ((TELEMETRY_STREAMS as readonly string[]).includes(text)) return { by: 'stream', value: text };
  if (text in TELEMETRY_EVENTS) return { by: 'name', value: text };
  return { by: 'subject', value: text };
}

// `events [stream | event name | correlation id | subject] [count]`: the stored telemetry, newest last.
consoleCommand(KERNEL_COMMANDS.events, async (args: string[]) => {
  const countArg = args.find((a) => /^\d+$/.test(a));
  const filter = filterOf(args.find((a) => a !== countArg));
  const limit = Math.min(Math.max(Number(countArg) || 20, 1), 200);
  await flush();
  const rows = await recentEvents(kernel.db, filter, limit);
  if (!rows.ok) return console.log(`failed: ${rows.reason}`);
  if (rows.value.length === 0) return console.log('(no events)');
  for (const e of rows.value.reverse()) {
    const who = [e.actor, e.subject && `-> ${e.subject}`].filter(Boolean).join(' ');
    console.log(`${new Date(e.createdAt).toISOString()} ${e.name.padEnd(22)} ${who}  [${e.correlationId}]`);
    if (e.data) console.log(`    ${e.data.length > 300 ? `${e.data.slice(0, 300)}…` : e.data}`);
  }
});
