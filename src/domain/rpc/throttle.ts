/**
 * Rejections are always counted but logged at most once per window per key, so a spamming client can't flood the
 * console (AGENTS.md invariant 7: logged, rate-limited, never silently dropped). Pure: the caller passes the clock.
 */
export class LogThrottle {
  private readonly windows = new Map<string, { start: number; suppressed: number }>();

  constructor(private readonly windowMs = 10_000) {}

  /**
   * `null` to stay quiet, otherwise how many earlier hits were suppressed since the last line (log it with them).
   */
  hit(key: string, now: number): number | null {
    const window = this.windows.get(key);
    if (!window || now - window.start >= this.windowMs) {
      this.windows.set(key, { start: now, suppressed: 0 });
      return window?.suppressed ?? 0;
    }
    window.suppressed += 1;
    return null;
  }

  forget(prefix: string): void {
    for (const key of this.windows.keys()) if (key.startsWith(prefix)) this.windows.delete(key);
  }
}

/** JSON size of a payload in characters; `Infinity` when it can't be serialised (cycles, BigInt). */
export function payloadSize(payload: unknown): number {
  try {
    return JSON.stringify(payload ?? null).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}
