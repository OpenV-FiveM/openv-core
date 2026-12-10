import {
  KERNEL_CONFIG_NAMESPACES,
  KERNEL_PERMISSIONS,
  SPATIAL_DEFAULTS,
  SPATIAL_EVENTS,
  zoneDefinitionSchema,
  type Vec3,
  type ZoneDefinition,
} from '@openv/contracts';
import { ZoneIndex } from '@openv/shared';
import { zoneProblems } from '../../domain/spatial/checks.ts';
import { registerNamespace } from '../config/config.ts';
import { kernel } from '../kernel.ts';
import { emitClient } from '../rpc/server.ts';

// docs/02-core-kernel-spec.md §5. Published `spatial.zones` records are the source of truth; the server decides who
// is in a zone from its own view of the ped and the routing bucket. Clients get keyed deltas for UX hints only.

const index = new ZoneIndex<ZoneDefinition>(SPATIAL_DEFAULTS.cellSize);
const live = (zone: ZoneDefinition, bucket: number) =>
  zone.enabled && (zone.bucket === null || zone.bucket === bucket);

export const zoneCount = (): number => index.size;
export const zoneList = (): [string, ZoneDefinition][] =>
  index.entries().sort(([a], [b]) => a.localeCompare(b));
export const enabledZones = (): [string, ZoneDefinition][] => zoneList().filter(([, z]) => z.enabled);
export const zone = (id: string): ZoneDefinition | undefined => index.get(id);

export const zonesAt = (point: Vec3, bucket: number): string[] =>
  index.at(point, (z) => live(z, bucket)).map(([id]) => id);

/** Where the server sees the player, or null if they have no ped yet. */
export function playerPosition(source: number): { point: Vec3; bucket: number } | null {
  const ped = GetPlayerPed(String(source));
  if (!ped) return null;
  const [x = 0, y = 0, z = 0] = GetEntityCoords(ped) as number[];
  return { point: { x, y, z }, bucket: GetPlayerRoutingBucket(String(source)) };
}

export function zonesOfPlayer(source: number): string[] {
  const at = playerPosition(source);
  return at ? zonesAt(at.point, at.bucket) : [];
}

export function isPlayerInZone(source: number, id: string): boolean {
  const z = index.get(id);
  const at = playerPosition(source);
  return !!z && !!at && zonesAt(at.point, at.bucket).includes(id);
}

function broadcast(id: string, value: ZoneDefinition | null): void {
  for (const session of kernel.sessions.list()) {
    emitClient(SPATIAL_EVENTS.zoneChanged, session.sessionId, { id, zone: value?.enabled ? value : null });
  }
}

registerNamespace<ZoneDefinition>({
  namespace: KERNEL_CONFIG_NAMESPACES.zones,
  schema: zoneDefinitionSchema,
  schemaVersion: 1,
  permission: KERNEL_PERMISSIONS.spatialZonesPublish.node,
  validate: (_key, value) => zoneProblems(value),
  apply(values) {
    for (const [id] of index.entries()) {
      if (!values.has(id)) {
        index.delete(id);
        broadcast(id, null);
      }
    }
    for (const [id, value] of values) {
      if (JSON.stringify(index.get(id)) === JSON.stringify(value)) continue;
      index.set(id, value);
      broadcast(id, value);
    }
  },
});
