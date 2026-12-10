import {
  FIRST_MANAGED_BUCKET,
  type BucketLockdown,
  type Result,
  type RoutingFailure,
} from '@openv/contracts';
import { err, ok } from '@openv/shared';

export interface Bucket {
  id: number;
  label: string;
  resource: string;
  lockdown: BucketLockdown;
  population: boolean;
  autoRelease: boolean;
  players: Set<number>;
}

/** Which managed buckets exist, who owns them and who is in them. Natives are applied by the runtime. */
export class BucketBook {
  private readonly buckets = new Map<number, Bucket>();
  private readonly named = new Map<string, number>();

  create(resource: string, options: Partial<Omit<Bucket, 'id' | 'resource' | 'players'>>): Bucket {
    let id = FIRST_MANAGED_BUCKET;
    while (this.buckets.has(id)) id += 1;
    const bucket: Bucket = {
      id,
      label: options.label?.slice(0, 64) || `${resource}:${id}`,
      resource,
      lockdown: options.lockdown ?? 'strict',
      population: options.population ?? false,
      autoRelease: options.autoRelease ?? false,
      players: new Set(),
    };
    this.buckets.set(id, bucket);
    return bucket;
  }

  /** The bucket with this name, or null. A name stays with its bucket until the bucket is released. */
  findNamed(name: string): number | null {
    const id = this.named.get(name);
    return id !== undefined && this.buckets.has(id) ? id : null;
  }

  name(name: string, id: number): void {
    this.named.set(name, id);
  }

  get(id: number): Bucket | undefined {
    return this.buckets.get(id);
  }

  isKnown = (id: number): boolean => id === 0 || this.buckets.has(id);

  list(): Bucket[] {
    return [...this.buckets.values()].sort((a, b) => a.id - b.id);
  }

  /** Removes a bucket; only its owner may. Returns the players who were in it. */
  release(resource: string | null, id: number): Result<number[], RoutingFailure> {
    const bucket = this.buckets.get(id);
    if (!bucket) return err('unknown_bucket');
    if (resource !== null && bucket.resource !== resource) return err('not_owner');
    this.buckets.delete(id);
    for (const [name, value] of this.named) if (value === id) this.named.delete(name);
    return ok([...bucket.players]);
  }

  ownedBy(resource: string): number[] {
    return this.list()
      .filter((b) => b.resource === resource)
      .map((b) => b.id);
  }

  /** Records a move; returns the bucket to auto-release, if the player was its last. */
  move(source: number, from: number, to: number): number | null {
    this.buckets.get(to)?.players.add(source);
    return this.leave(source, from);
  }

  /** The player left (moved or dropped); returns a bucket to auto-release, if any. */
  leave(source: number, from: number): number | null {
    const bucket = this.buckets.get(from);
    if (!bucket) return null;
    bucket.players.delete(source);
    return bucket.autoRelease && bucket.players.size === 0 ? bucket.id : null;
  }

  forgetPlayer(source: number): number[] {
    const release: number[] = [];
    for (const bucket of this.buckets.values()) {
      if (!bucket.players.has(source)) continue;
      const id = this.leave(source, bucket.id);
      if (id !== null) release.push(id);
    }
    return release;
  }
}
