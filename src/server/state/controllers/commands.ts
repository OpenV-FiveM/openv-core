import { consoleCommand } from '../../../runtime/commands.ts';
import { KERNEL_COMMANDS } from '@openv/contracts';
import { kernel } from '../../../runtime/kernel.ts';
import { guardedValues, setState } from '../../../runtime/state/guard.ts';

const SELF = GetCurrentResourceName();

consoleCommand(KERNEL_COMMANDS.state, (args: string[]) => {
  const [target, key, ...rest] = args;
  const player = Number(target);
  if (!Number.isInteger(player) || !kernel.sessions.bySourceId(player)) {
    return console.log(`usage: ${KERNEL_COMMANDS.state} <source> [key value]  (see sessions)`);
  }
  if (key) {
    const raw = rest.join(' ');
    let value: unknown = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // plain text value
    }
    const result = setState(SELF, { kind: 'player', source: player }, key, value);
    console.log(result.ok ? `set ${key} = ${JSON.stringify(value)}` : `refused: ${result.reason}`);
    return;
  }
  const values = guardedValues(player);
  if (values.size === 0) return console.log('no guarded state for this player');
  for (const [k, v] of values) console.log(`${k} = ${v}`);
});
