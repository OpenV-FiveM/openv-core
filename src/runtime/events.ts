import { createLogger } from './log.ts';

const log = createLogger('events');

/** FiveM connection deferrals (shape verified in Framework-V `packages/core-server/src/lifecycle.ts`). */
export interface Deferrals {
  /** Call synchronously in the handler. One tick must pass before the first `update` / `done`. */
  defer(): void;
  /** Text on the connecting player's loading screen. */
  update(message: string): void;
  /** With a reason the connection is refused; without one it is allowed. */
  done(failureReason?: string): void;
}

type ServerEventMap = {
  /** `source` is temporary: valid for identifier lookups only, until `playerJoining`. */
  playerConnecting: [tempSource: number, name: string, deferrals: Deferrals];
  /** `oldSource` is the temporary id the player had while connecting. */
  playerJoining: [source: number, oldSource: number];
  playerDropped: [source: number, reason: string];
  onResourceStop: [resource: string];
  entityRemoved: [entity: number];
  /** txAdmin's scheduled restart warnings (30, 15, 10, 5, 4, 3, 2, 1 minutes before by default). */
  'txAdmin:events:scheduledRestart': [secondsRemaining: number];
};

type Handler<A extends unknown[]> = (...args: A) => void | Promise<void>;

/** Real FXServer event name → typed arguments. Mapping runs synchronously, so it can read the `source` global. */
const MAP: { [K in keyof ServerEventMap]: (...raw: any[]) => ServerEventMap[K] } = {
  playerConnecting: (name: string, _setKickReason: unknown, deferrals: Deferrals) => [
    Number(source),
    String(name),
    deferrals,
  ],
  playerJoining: (oldSource: string) => [Number(source), Number(oldSource)],
  playerDropped: (reason: string) => [Number(source), String(reason)],
  onResourceStop: (resource: string) => [String(resource)],
  entityRemoved: (entity: number) => [Number(entity)],
  'txAdmin:events:scheduledRestart': (event: { secondsRemaining?: unknown }) => [
    Number(event?.secondsRemaining),
  ],
};

const handlers = new Map<keyof ServerEventMap, Set<Handler<any>>>();

/**
 * One engine listener per event, fanned out to typed handlers; a failing handler never stops the others
 * (pattern: Framework-V `packages/shared/src/bus.ts`). Returns a function that removes the handler.
 */
export function onServerEvent<K extends keyof ServerEventMap>(
  event: K,
  handler: Handler<ServerEventMap[K]>,
): () => void {
  let set = handlers.get(event);
  if (!set) {
    handlers.set(event, (set = new Set()));
    const listeners = set;
    on(event, (...raw: any[]) => {
      const args = MAP[event](...raw);
      for (const h of [...listeners]) {
        try {
          const result = h(...args);
          if (result instanceof Promise)
            result.catch((error: unknown) => log.error(`${event} handler failed`, { error }));
        } catch (error) {
          log.error(`${event} handler failed`, { error });
        }
      }
    });
  }
  set.add(handler);
  return () => void set.delete(handler);
}
