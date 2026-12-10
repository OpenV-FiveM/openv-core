import { KERNEL_COMMANDS, KERNEL_RPCS } from '@openv/contracts';
import { callServer, registerRpc } from '../rpc/client.ts';

registerRpc(KERNEL_RPCS.probe, () => null);

// F8: `ping [count]`. A count above the rate limit (10 at once) shows `rate_limited` answers.
RegisterCommand(
  KERNEL_COMMANDS.ping,
  async (_source: number, args: string[]) => {
    const count = Math.min(Math.max(Number(args[0]) || 1, 1), 50);
    const started = GetGameTimer();
    const results = await Promise.all(
      Array.from({ length: count }, () => callServer(KERNEL_RPCS.ping, null)),
    );
    const ms = GetGameTimer() - started;
    const tally = new Map<string, number>();
    for (const r of results) tally.set(r.ok ? 'ok' : r.error, (tally.get(r.ok ? 'ok' : r.error) ?? 0) + 1);
    const first = results.find((r) => r.ok);
    console.log(
      `ping x${count} in ${ms} ms: ${[...tally].map(([k, n]) => `${k} ${n}`).join(', ')}` +
        (first?.ok ? ` | session ${first.data.sessionId}, account ${first.data.accountId}` : ''),
    );
  },
  false,
);

// F8: `bug <what happened>`. The server stores a snapshot and answers the number to give to staff.
RegisterCommand(
  KERNEL_COMMANDS.bug,
  async (_source: number, args: string[]) => {
    const description = args.join(' ').trim();
    if (description.length < 3) return console.log('usage: bug <what happened>');
    const result = await callServer(KERNEL_RPCS.reportBug, { description: description.slice(0, 1_000) });
    console.log(
      result.ok
        ? `bug report #${result.data.id} saved. Give this number to staff.`
        : result.error === 'rate_limited'
          ? 'bug: too many reports, try again in a minute'
          : `bug: not saved (${result.error})`,
    );
  },
  false,
);
