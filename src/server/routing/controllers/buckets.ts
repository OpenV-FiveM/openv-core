import { KERNEL_COMMANDS } from '@openv/contracts';
import { consoleCommand } from '../../../runtime/commands.ts';
import { onServerEvent } from '../../../runtime/events.ts';
import { kernel } from '../../../runtime/kernel.ts';
import {
  bucketList,
  bucketOf,
  forgetPlayer,
  movePlayer,
  releaseBucket,
  releaseBucketsOf,
} from '../../../runtime/routing/routing.ts';

onServerEvent('playerDropped', (source) => forgetPlayer(source));
onServerEvent('onResourceStop', (resource) => releaseBucketsOf(resource));

const USAGE = [
  'buckets',
  'buckets where <server id>',
  'buckets move <server id> <bucket>',
  'buckets release <bucket>',
];

consoleCommand(KERNEL_COMMANDS.buckets, (args: string[]) => {
  const [verb, a, b] = args;
  if (!verb) {
    const list = bucketList();
    if (list.length === 0) console.log('(no managed buckets; everyone is in the world, bucket 0)');
    for (const x of list)
      console.log(
        `${String(x.id).padEnd(6)} ${x.resource.padEnd(18)} ${x.lockdown.padEnd(8)} players ${String(x.players.size).padEnd(3)} ${x.autoRelease ? 'auto ' : ''}${x.label}`,
      );
    return;
  }
  if (verb === 'where' && a) {
    if (!kernel.sessions.bySourceId(Number(a))) return console.log('no such player (see sessions)');
    return console.log(`player ${a} is in bucket ${bucketOf(Number(a))}`);
  }
  if (verb === 'move' && a && b) {
    const result = movePlayer('system:console', Number(a), Number(b));
    return console.log(result.ok ? `moved ${a} to bucket ${b}` : `refused: ${result.reason}`);
  }
  if (verb === 'release' && a) {
    const result = releaseBucket(null, Number(a));
    return console.log(result.ok ? `released bucket ${a}` : `refused: ${result.reason}`);
  }
  for (const line of USAGE) console.log(line);
});
