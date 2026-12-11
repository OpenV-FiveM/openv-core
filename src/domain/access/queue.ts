/** The connect queue's bookkeeping, pure (pattern: Framework-V `fv-core/src/server/identity/managers/queue.ts`). */

export interface QueueOptions {
  /** Leaving the queue keeps your place this long. */
  savedPositionMs: number;
  /** An admitted player's slot is held this long while they load in. */
  holdMs: number;
}

export interface Ticket {
  /** The connecting player's temporary id. */
  key: number;
  accountId: number;
  priority: number;
  /** Priority breakdown lines, e.g. "Crash priority +50". */
  reasons: string[];
}

export interface Waiting extends Ticket {
  /** Queue order: when they first queued (kept through a saved position). */
  joinedAt: number;
  /** This connection's start, for "time in queue". */
  startedAt: number;
  savedPosition: boolean;
}

export class ConnectQueue {
  private readonly waiting: Waiting[] = [];
  private readonly held = new Map<number, number>();
  private readonly saved = new Map<number, { joinedAt: number; expires: number }>();

  constructor(private readonly options: QueueOptions) {}

  /** Free slots: the cap minus players on the server minus slots held for players loading in. */
  free = (cap: number, players: number): number => cap - players - this.held.size;

  /** Straight in when nobody waits and there is room (returns true, slot held); otherwise queued. */
  add(ticket: Ticket, now: number, cap: number, players: number): boolean {
    if (this.waiting.length === 0 && this.free(cap, players) > 0) {
      this.hold(ticket, now);
      return true;
    }
    const kept = this.saved.get(ticket.accountId);
    const savedPosition = kept !== undefined && kept.expires > now;
    const joinedAt = savedPosition ? kept.joinedAt : now;
    this.saved.set(ticket.accountId, { joinedAt, expires: now + this.options.savedPositionMs });
    this.waiting.push({ ...ticket, joinedAt, startedAt: now, savedPosition });
    this.sort();
    return false;
  }

  private hold(ticket: Ticket, now: number): void {
    this.held.set(ticket.key, now + this.options.holdMs);
    this.saved.delete(ticket.accountId);
  }

  private sort(): void {
    this.waiting.sort((a, b) => b.priority - a.priority || a.joinedAt - b.joinedAt);
  }

  /**
   * One second of the queue: forgets players who closed FiveM and expired holds, then admits from the front while
   * there is room. Returns who was admitted and who left.
   */
  tick(
    now: number,
    cap: number,
    players: number,
    connected: (key: number) => boolean,
  ): { admitted: Waiting[]; left: Waiting[]; expired: number[] } {
    const expired: number[] = [];
    for (const [key, until] of this.held)
      if (until <= now || !connected(key)) {
        this.held.delete(key);
        expired.push(key);
      }
    const left: Waiting[] = [];
    for (let i = this.waiting.length - 1; i >= 0; i -= 1)
      if (!connected(this.waiting[i]!.key)) left.push(...this.waiting.splice(i, 1));
    for (const [accountId, kept] of this.saved) if (kept.expires <= now) this.saved.delete(accountId);
    // Still waiting: the saved place lasts from now.
    for (const w of this.waiting)
      this.saved.set(w.accountId, { joinedAt: w.joinedAt, expires: now + this.options.savedPositionMs });

    const admitted: Waiting[] = [];
    while (this.waiting.length > 0 && this.free(cap, players) > 0) {
      const next = this.waiting.shift()!;
      this.hold(next, now);
      admitted.push(next);
    }
    return { admitted, left, expired };
  }

  /** The admitted player arrived (`playerJoining`): the held slot is now a real player. */
  joined = (key: number): boolean => this.held.delete(key);

  /** Everyone waiting, in order. */
  list = (): readonly Waiting[] => this.waiting;

  /** Sends everyone waiting away; returns them. */
  clear(): Waiting[] {
    return this.waiting.splice(0, this.waiting.length);
  }

  heldCount = (): number => this.held.size;
}

/** "N minute(s)" (at least 1), or "H hour(s) M minute(s)". */
export function formatQueueTime(ms: number): string {
  const total = Math.floor(ms / 60_000);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  const m = (n: number) => `${n} ${n === 1 ? 'minute' : 'minutes'}`;
  return hours >= 1 ? `${hours} ${hours === 1 ? 'hour' : 'hours'} ${m(minutes)}` : m(Math.max(1, minutes));
}

export function queueMessage(position: number, total: number, w: Waiting, now: number): string {
  let text = `You are ${position} of ${total} in the queue. Time waiting: ${formatQueueTime(now - w.startedAt)}.`;
  if (w.priority > 0) text += `\n\nPriority ${w.priority}:${w.reasons.map((r) => `\n${r}`).join('')}`;
  if (w.savedPosition) text += '\n\nYou were given back your saved place in the queue.';
  return text;
}
