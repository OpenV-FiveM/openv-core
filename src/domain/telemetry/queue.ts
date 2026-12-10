import { LOG_LEVELS, type LogLevel } from '@openv/contracts';

/**
 * A capped FIFO for batched writes (Framework-V `logger/services/sink.ts`, `audit/services/trail.ts`). Beyond the cap
 * the oldest entries go first and are counted, so the doctor can report them.
 */
export class BatchQueue<T> {
  private items: T[] = [];
  dropped = 0;

  constructor(private readonly cap: number) {}

  push(item: T): void {
    this.items.push(item);
    this.trim();
  }

  take(max: number): T[] {
    return this.items.splice(0, max);
  }

  /** Puts a failed batch back at the front. */
  restore(batch: T[]): void {
    this.items.unshift(...batch);
    this.trim();
  }

  get size(): number {
    return this.items.length;
  }

  private trim(): void {
    const over = this.items.length - this.cap;
    if (over > 0) {
      this.items.splice(0, over);
      this.dropped += over;
    }
  }
}

export const parseLevel = (value: string, fallback: LogLevel): LogLevel =>
  (LOG_LEVELS as readonly string[]).includes(value.trim().toLowerCase())
    ? (value.trim().toLowerCase() as LogLevel)
    : fallback;

export const atLeast = (level: LogLevel, min: LogLevel): boolean =>
  LOG_LEVELS.indexOf(level) >= LOG_LEVELS.indexOf(min);

/** JSON for a LONGTEXT column; oversized or unserialisable data is replaced by a marker. */
export function encodeJson(value: Record<string, unknown> | null, maxChars: number): string | null {
  if (!value) return null;
  try {
    const json = JSON.stringify(value, (_k, v: unknown) =>
      v instanceof Error ? v.message : typeof v === 'bigint' ? String(v) : v,
    );
    return json.length > maxChars ? JSON.stringify({ truncated: true, chars: json.length }) : json;
  } catch {
    return JSON.stringify({ unserialisable: true });
  }
}
