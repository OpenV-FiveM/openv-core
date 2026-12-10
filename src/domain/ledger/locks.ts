/**
 * In-process queue per ledger account: a transfer waits here until no other transfer in this server touches any of
 * its accounts, so the database never holds a pile of transactions waiting on the same row locks (which exhausted
 * the connection pool and tripped the circuit breaker in the stress test). Keys are taken together, so two
 * transfers over the same pair can't deadlock.
 */
export class KeyedLock {
  private readonly tails = new Map<number, Promise<void>>();

  async run<T>(keys: readonly number[], fn: () => Promise<T>): Promise<T> {
    const unique = [...new Set(keys)];
    const previous = unique.map((k) => this.tails.get(k) ?? Promise.resolve());
    let release!: () => void;
    const mine = new Promise<void>((resolve) => (release = resolve));
    for (const k of unique) this.tails.set(k, mine);
    try {
      await Promise.all(previous);
      return await fn();
    } finally {
      release();
      for (const k of unique) if (this.tails.get(k) === mine) this.tails.delete(k);
    }
  }

  /** Keys with a transfer running or waiting. */
  get busy(): number {
    return this.tails.size;
  }
}
