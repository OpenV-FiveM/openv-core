import type { SessionId } from '@openv/contracts';

export interface TeardownOwner {
  /** The resource that created the thing (`GetInvokingResource()` at the boundary). */
  resource: string;
  /** Set when the thing belongs to one player's session and must go when they drop. */
  sessionId?: SessionId;
}

export interface TeardownFailure {
  label: string;
  resource: string;
  sessionId?: SessionId;
  error: unknown;
}

interface Entry {
  id: number;
  owner: TeardownOwner;
  label: string;
  release: () => void | Promise<void>;
}

/**
 * Deterministic teardown (docs/02-core-kernel-spec.md §10, AGENTS.md invariant 9). Everything a resource or session
 * creates is tracked with a release function. On resource stop or player drop the kernel releases what that owner
 * created, newest first, and reports anything that failed instead of throwing.
 */
export class TeardownRegistry {
  private readonly entries = new Map<number, Entry>();
  private nextId = 1;

  /** Returns a function that releases this one entry early (and forgets it). */
  track(
    owner: TeardownOwner,
    label: string,
    release: () => void | Promise<void>,
  ): () => Promise<TeardownFailure[]> {
    const id = this.nextId++;
    this.entries.set(id, { id, owner, label, release });
    return () => this.releaseWhere((e) => e.id === id);
  }

  releaseResource(resource: string): Promise<TeardownFailure[]> {
    return this.releaseWhere((e) => e.owner.resource === resource);
  }

  releaseSession(sessionId: SessionId): Promise<TeardownFailure[]> {
    return this.releaseWhere((e) => e.owner.sessionId === sessionId);
  }

  /** Tracked entries per resource, for the doctor and the support bundle. */
  counts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const e of this.entries.values())
      counts.set(e.owner.resource, (counts.get(e.owner.resource) ?? 0) + 1);
    return counts;
  }

  private async releaseWhere(match: (entry: Entry) => boolean): Promise<TeardownFailure[]> {
    const doomed = [...this.entries.values()].filter(match).sort((a, b) => b.id - a.id);
    for (const entry of doomed) this.entries.delete(entry.id);
    const failures: TeardownFailure[] = [];
    for (const entry of doomed) {
      try {
        await entry.release();
      } catch (error) {
        failures.push({
          label: entry.label,
          resource: entry.owner.resource,
          sessionId: entry.owner.sessionId,
          error,
        });
      }
    }
    return failures;
  }
}
