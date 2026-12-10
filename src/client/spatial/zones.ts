import {
  KERNEL_COMMANDS,
  SPATIAL_DEFAULTS,
  SPATIAL_EVENTS,
  SPATIAL_RPCS,
  type ZoneDefinition,
} from '@openv/contracts';
import { ZoneIndex } from '@openv/shared';
import { callServer, registerEvent } from '../rpc/client.ts';

// Client mirror of the published zones (docs/reference/spatial.md). Enter/exit here are UX hints only: the server
// decides from its own view of the ped. The client can't see its routing bucket, so it ignores buckets.

const NEAR_MS = 250;
const FAR_MS = 2_000;

const index = new ZoneIndex<ZoneDefinition>(SPATIAL_DEFAULTS.cellSize);
let inside = new Set<string>();
let watching = false;
let stopped = false;

registerEvent(SPATIAL_EVENTS.zoneChanged, ({ id, zone }) => {
  if (zone) index.set(id, zone);
  else index.delete(id);
});

async function load(): Promise<void> {
  for (let attempt = 0; attempt < 10 && !stopped; attempt++) {
    let page = 0;
    let failed = false;
    for (;;) {
      const result = await callServer(SPATIAL_RPCS.zones, { page });
      if (!result.ok) {
        failed = true;
        break;
      }
      for (const { id, zone } of result.data.zones) index.set(id, zone);
      if (!result.data.more) break;
      page++;
    }
    if (!failed) return;
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 3_000));
  }
}

/** Zones the client believes it is in (a UX hint; the server decides). */
export const insideZones = (): string[] => [...inside];
export const isInside = (id: string): boolean => inside.has(id);

function check(): number {
  const [x = 0, y = 0, z = 0] = GetEntityCoords(PlayerPedId(), false) as number[];
  const point = { x, y, z };
  const now = new Set(index.at(point).map(([id]) => id));
  if (watching) {
    for (const id of now) if (!inside.has(id)) console.log(`[zones] entered ${id}`);
    for (const id of inside) if (!now.has(id)) console.log(`[zones] left ${id}`);
  }
  inside = now;
  return index.near(point) ? NEAR_MS : FAR_MS;
}

function loop(): void {
  if (stopped) return;
  let wait = FAR_MS;
  try {
    wait = check();
  } catch (error) {
    console.error(`[zones] check failed: ${String(error)}`);
  }
  setTimeout(loop, wait);
}

on('onClientResourceStop', (resource: string) => {
  if (resource === GetCurrentResourceName()) stopped = true;
});

void load().then(loop);

// F8: `zones` lists the zones you are in; `zones watch` toggles enter/exit messages.
RegisterCommand(
  KERNEL_COMMANDS.zones,
  (_source: number, args: string[]) => {
    if (args[0] === 'watch') {
      watching = !watching;
      return console.log(`[zones] enter/exit messages ${watching ? 'on' : 'off'}`);
    }
    console.log(`[zones] ${index.size} zones loaded; in: ${[...inside].join(', ') || '(none)'}`);
  },
  false,
);
