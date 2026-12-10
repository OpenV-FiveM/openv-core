import type { BucketOptions, CorrelationId, PrincipalId, Result, RoutingFailure } from '@openv/contracts';
import { BUCKET_LOCKDOWNS } from '@openv/contracts';
import { err, ok } from '@openv/shared';
import { BucketBook, type Bucket } from '../../domain/routing/buckets.ts';
import { runHook } from '../hooks/hooks.ts';
import { kernel } from '../kernel.ts';
import { record } from '../telemetry/telemetry.ts';

// docs/reference/sdk.md#routing. Pattern: Framework-V `fv-core/src/server/routing/managers/buckets.ts`.

const book = new BucketBook();

const clean = (options: BucketOptions) => ({
  label: typeof options.label === 'string' ? options.label : undefined,
  lockdown: BUCKET_LOCKDOWNS.includes(options.lockdown as never) ? options.lockdown : undefined,
  population: options.population === true,
  autoRelease: options.autoRelease === true,
});

export function createBucket(resource: string, options: BucketOptions = {}): number {
  const bucket = book.create(resource, clean(options));
  SetRoutingBucketEntityLockdownMode(bucket.id, bucket.lockdown);
  SetRoutingBucketPopulationEnabled(bucket.id, bucket.population);
  return bucket.id;
}

/** The bucket with this name, created with `options` if there is none (one per apartment, say). */
export function namedBucket(resource: string, name: string, options: BucketOptions = {}): number {
  const existing = book.findNamed(name);
  if (existing !== null) return existing;
  const id = createBucket(resource, { label: name, ...options });
  book.name(name, id);
  return id;
}

export const findNamedBucket = (name: string): number | null => book.findNamed(name);
export const bucketOf = (source: number): number => GetPlayerRoutingBucket(String(source));
export const bucketList = (): Bucket[] => book.list();

/** Objects attached to the player (props, carried items) go with them. */
function moveAttached(source: number, to: number): void {
  const ped = GetPlayerPed(String(source));
  if (!ped) return;
  for (const object of GetAllObjects() as number[])
    if (DoesEntityExist(object) && GetEntityAttachedTo(object) === ped) SetEntityRoutingBucket(object, to);
}

function moved(source: number, from: number, to: number, actor: PrincipalId, correlationId?: CorrelationId) {
  const session = kernel.sessions.bySourceId(source);
  record('routing:playerMoved', {
    correlationId: correlationId ?? (kernel.newId() as CorrelationId),
    actor,
    subject: session ? `account:${session.account.id}` : `source:${source}`,
    sessionId: session?.sessionId ?? null,
    data: { from, to },
  });
  void runHook('openv-core', 'routing:playerMoved', [source, from, to]);
}

export function movePlayer(
  actor: PrincipalId,
  source: number,
  to: number,
  correlationId?: CorrelationId,
): Result<true, RoutingFailure> {
  if (!kernel.sessions.bySourceId(source)) return err('offline');
  if (!Number.isInteger(to) || !book.isKnown(to)) return err('unknown_bucket');
  const from = bucketOf(source);
  if (from === to) return ok(true);
  SetPlayerRoutingBucket(String(source), to);
  moveAttached(source, to);
  moved(source, from, to, actor, correlationId);
  const release = book.move(source, from, to);
  if (release !== null) releaseBucket(null, release);
  return ok(true);
}

export function moveEntity(entity: number, to: number): Result<true, RoutingFailure> {
  if (!DoesEntityExist(entity)) return err('no_entity');
  if (!Number.isInteger(to) || !book.isKnown(to)) return err('unknown_bucket');
  SetEntityRoutingBucket(entity, to);
  return ok(true);
}

/** Entities left behind would appear in the next bucket that reuses the id. */
function deleteEntitiesIn(id: number): number {
  let deleted = 0;
  for (const entity of [...GetAllVehicles(), ...GetAllPeds(), ...GetAllObjects()] as number[]) {
    if (!DoesEntityExist(entity) || GetEntityRoutingBucket(entity) !== id || IsPedAPlayer(entity)) continue;
    DeleteEntity(entity);
    deleted += 1;
  }
  return deleted;
}

/** `resource` null = the kernel (auto-release, teardown, console). Players inside go back to the world (0). */
export function releaseBucket(resource: string | null, id: number): Result<true, RoutingFailure> {
  const bucket = book.get(id);
  const released = book.release(resource, id);
  if (!released.ok) return released;
  const correlationId = kernel.newId() as CorrelationId;
  const actor: PrincipalId = resource ? `resource:${resource}` : 'system:routing';
  for (const source of released.value) {
    if (!kernel.sessions.bySourceId(source)) continue;
    SetPlayerRoutingBucket(String(source), 0);
    moveAttached(source, 0);
    moved(source, id, 0, actor, correlationId);
  }
  const deleted = deleteEntitiesIn(id);
  record('routing:bucketReleased', {
    correlationId,
    actor,
    subject: `bucket:${id}`,
    data: {
      label: bucket?.label ?? null,
      owner: bucket?.resource ?? null,
      players: released.value.length,
      deleted,
    },
  });
  return ok(true);
}

export function releaseBucketsOf(resource: string): void {
  for (const id of book.ownedBy(resource)) releaseBucket(null, id);
}

export function forgetPlayer(source: number): void {
  for (const id of book.forgetPlayer(source)) releaseBucket(null, id);
}
