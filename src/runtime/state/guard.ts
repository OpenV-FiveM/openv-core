import type { CorrelationId, Result, StateFailure, StateTarget } from '@openv/contracts';
import { err, ok } from '@openv/shared';
import { StateBook } from '../../domain/state/guard.ts';
import { LogThrottle } from '../../domain/rpc/throttle.ts';
import { kernel } from '../kernel.ts';
import { createLogger } from '../log.ts';
import { record } from '../telemetry/telemetry.ts';

// docs/02-core-kernel-spec.md §6, Framework-V `fv-core/src/server/state/managers/guard.ts`. The engine can't refuse
// a state bag write and clients may write their own player bag and entities they own, so every guarded key has one
// change handler that puts back any value the server didn't write. Global state can only be written by the server.

const log = createLogger('state');
const book = new StateBook();
const warnings = new LogThrottle();
const watched = new Set<string>();
const entityBags = new Map<number, string>();
const NO_FILTER = null as unknown as string;

const states = new Map<string, StateBagInterface>();

function resolve(target: StateTarget): { bag: string; state: StateBagInterface } | null {
  if (target.kind === 'global') return { bag: 'global', state: GlobalState };
  if (target.kind === 'player') {
    if (!kernel.sessions.bySourceId(target.source)) return null;
    return { bag: `player:${target.source}`, state: Player(target.source).state };
  }
  if (!DoesEntityExist(target.entity)) return null;
  const bag = `entity:${NetworkGetNetworkIdFromEntity(target.entity)}`;
  entityBags.set(target.entity, bag);
  return { bag, state: Entity(target.entity).state };
}

function watch(key: string): void {
  if (watched.has(key)) return;
  watched.add(key);
  AddStateBagChangeHandler(key, NO_FILTER, (bag: string, _key: string, value: unknown) => {
    const expected = book.check(bag, key, value);
    if (expected === null) return;
    const state = states.get(bag);
    // The handler runs before the new value is stored, so the revert waits a tick.
    if (state) setTimeout(() => state.set(key, JSON.parse(expected), true), 0);
    if (warnings.hit(`${bag}|${key}`, kernel.now()) === null) return;

    const offender = GetPlayerFromStateBagName(bag);
    const session = offender ? kernel.sessions.bySourceId(offender) : null;
    log.warn('reverted a state write the server did not make', { bag, key, sessionId: session?.sessionId });
    record('state:reverted', {
      correlationId: kernel.newId() as CorrelationId,
      actor: session ? `account:${session.account.id}` : null,
      subject: `${bag} ${key}`,
      sessionId: session?.sessionId ?? null,
    });
  });
}

/** The only way OpenV writes replicated state. One writer per key; a second resource is refused and recorded. */
export function setState(
  resource: string,
  target: StateTarget,
  key: string,
  value: unknown,
): Result<true, StateFailure> {
  const claimed = book.claim(resource, key, value);
  if (!claimed.ok) {
    if (claimed.reason === 'not_owner') {
      log.warn('state key written by a second resource', { key, writer: resource, detail: claimed.message });
      record('state:refused', {
        correlationId: kernel.newId() as CorrelationId,
        actor: null,
        subject: key,
        data: { resource },
      });
    }
    return claimed;
  }
  const resolved = resolve(target);
  if (!resolved) return err('no_target');
  states.set(resolved.bag, resolved.state);
  // Remembered before the write, so the change handler sees it as the server's own.
  book.remember(resolved.bag, key, claimed.value);
  if (target.kind !== 'global') watch(key);
  resolved.state.set(key, value ?? null, true);
  return ok(true);
}

export function guardedValues(source: number): ReadonlyMap<string, string> {
  return book.values(`player:${source}`);
}

export function forgetPlayerState(source: number): void {
  const bag = `player:${source}`;
  book.forgetBag(bag);
  states.delete(bag);
  warnings.forget(`${bag}|`);
}

export function forgetEntityState(entity: number): void {
  const bag = entityBags.get(entity);
  if (bag === undefined) return;
  entityBags.delete(entity);
  book.forgetBag(bag);
  states.delete(bag);
}

export const releaseStateOwner = (resource: string) => book.releaseOwner(resource);
