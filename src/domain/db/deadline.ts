/** Injected timers, so the deadline logic stays free of host globals and is testable. */
export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export type DeadlineOutcome<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'error'; error: unknown }
  | { kind: 'timeout' };

/**
 * Races `work` against a deadline. oxmysql cannot cancel a running query, so on timeout the work is **abandoned,
 * not cancelled**: if it settles later, `onLate` is told so the adapter can log it (docs/01 §6.2).
 */
export function withDeadline<T>(
  work: Promise<T>,
  ms: number,
  timers: Timers,
  onLate: (outcome: { kind: 'ok' } | { kind: 'error'; error: unknown }) => void = () => {},
): Promise<DeadlineOutcome<T>> {
  return new Promise((resolve) => {
    let settled = false;
    const handle = timers.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ kind: 'timeout' });
    }, ms);

    work.then(
      (value) => {
        if (settled) onLate({ kind: 'ok' });
        else {
          settled = true;
          timers.clearTimeout(handle);
          resolve({ kind: 'ok', value });
        }
        return undefined;
      },
      (error: unknown) => {
        if (settled) return onLate({ kind: 'error', error });
        settled = true;
        timers.clearTimeout(handle);
        resolve({ kind: 'error', error });
      },
    );
  });
}
