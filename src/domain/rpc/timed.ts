import type { Result, TimedActionFailure } from '@openv/contracts';
import { err, ok } from '@openv/shared';

/**
 * Server-checked durations (docs/02-core-kernel-spec.md §7): a client can't finish a 10-second action in 2 seconds
 * by sending "done" early. Pure: the caller passes the clock. Keyed by session and action key.
 */
export class TimedActions {
  private readonly actions = new Map<string, { readyAt: number }>();

  /** Starts (or restarts) an action. */
  start(sessionId: string, key: string, durationMs: number, now: number): void {
    this.actions.set(`${sessionId}|${key}`, { readyAt: now + Math.max(0, durationMs) });
  }

  /** Completes it if the server-side duration has passed; the action is forgotten either way except when too early. */
  complete(sessionId: string, key: string, now: number): Result<true, TimedActionFailure> {
    const id = `${sessionId}|${key}`;
    const action = this.actions.get(id);
    if (!action) return err('not_started');
    if (now < action.readyAt) return err('too_early', `${action.readyAt - now} ms left`);
    this.actions.delete(id);
    return ok(true);
  }

  cancel(sessionId: string, key: string): void {
    this.actions.delete(`${sessionId}|${key}`);
  }

  forgetSession(sessionId: string): void {
    const prefix = `${sessionId}|`;
    for (const id of this.actions.keys()) if (id.startsWith(prefix)) this.actions.delete(id);
  }
}
