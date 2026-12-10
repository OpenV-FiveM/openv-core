import { KERNEL_COMMANDS, SPATIAL_DEFAULTS, SPATIAL_RPCS } from '@openv/contracts';
import { kernel } from '../../../runtime/kernel.ts';
import { registerRpc } from '../../../runtime/rpc/server.ts';
import { enabledZones, playerPosition, zoneList, zonesAt } from '../../../runtime/spatial/spatial.ts';

registerRpc(SPATIAL_RPCS.zones, ({ page }) => {
  const all = enabledZones();
  const start = page * SPATIAL_DEFAULTS.pageSize;
  return {
    zones: all.slice(start, start + SPATIAL_DEFAULTS.pageSize).map(([id, zone]) => ({ id, zone })),
    more: start + SPATIAL_DEFAULTS.pageSize < all.length,
  };
});

const USAGE = ['zone list', 'zone where <server id>', 'zone test <x> <y> <z> [bucket]'];
const fixed = (n: number) => n.toFixed(2);

RegisterCommand(
  KERNEL_COMMANDS.zone,
  (source: number, args: string[]) => {
    if (source !== 0) return;
    const [verb, ...rest] = args;
    if (verb === 'list') {
      const zones = zoneList();
      if (zones.length === 0) console.log('(no zones published; see config set spatial.zones)');
      for (const [id, z] of zones) {
        const bucket = z.bucket === null ? 'every bucket' : `bucket ${z.bucket}`;
        console.log(
          `${id.padEnd(20)} ${z.shape.type.padEnd(9)} ${bucket.padEnd(13)} ${z.enabled ? '' : '(disabled) '}${z.label}`,
        );
      }
      return;
    }
    if (verb === 'where' && rest[0] && /^\d+$/.test(rest[0])) {
      const target = Number(rest[0]);
      if (!kernel.sessions.bySourceId(target)) return console.log('no such player (see sessions)');
      const at = playerPosition(target);
      if (!at) return console.log('that player has no ped yet');
      const ids = zonesAt(at.point, at.bucket);
      console.log(
        `player ${target} at ${fixed(at.point.x)} ${fixed(at.point.y)} ${fixed(at.point.z)}, bucket ${at.bucket}`,
      );
      return console.log(`  in: ${ids.join(', ') || '(no zones)'}`);
    }
    if (verb === 'test' && rest.length >= 3) {
      const [x, y, z, bucket = 0] = rest.map(Number);
      if (![x, y, z, bucket].every(Number.isFinite)) return console.log(USAGE[2]);
      const ids = zonesAt({ x: x!, y: y!, z: z! }, bucket);
      return console.log(`in: ${ids.join(', ') || '(no zones)'}`);
    }
    for (const line of USAGE) console.log(line);
  },
  true,
);
