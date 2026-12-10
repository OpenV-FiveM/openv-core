import type { BreakerState } from '@openv/contracts';

export interface BreakerOptions {
  /** Consecutive failures that open the breaker. */
  threshold: number;
  /** How long it stays open before letting one probe through. */
  cooldownMs: number;
}

export type BreakerTransition = { from: BreakerState; to: BreakerState };

/**
 * Circuit breaker for the database adapter (docs/01-workspace-and-tooling.md §6.2). Pure: the caller passes the
 * clock. After `threshold` consecutive failures it opens and refuses calls for `cooldownMs`; then it lets exactly
 * one probe through (half-open). The probe's outcome closes it or re-opens it.
 */
export class CircuitBreaker {
  private stateValue: BreakerState = 'closed';
  private failures = 0;
  private openedAt = 0;
  private probeInFlight = false;

  constructor(
    private readonly options: BreakerOptions,
    private readonly onTransition: (change: BreakerTransition) => void = () => {},
  ) {}

  get state(): BreakerState {
    return this.stateValue;
  }

  /** Whether a call may start now. In half-open state only the first caller gets `true` (the probe). */
  tryAcquire(now: number): boolean {
    if (this.stateValue === 'open') {
      if (now - this.openedAt < this.options.cooldownMs) return false;
      this.move('half_open');
    }
    if (this.stateValue === 'half_open') {
      if (this.probeInFlight) return false;
      this.probeInFlight = true;
    }
    return true;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.probeInFlight = false;
    if (this.stateValue !== 'closed') this.move('closed');
  }

  recordFailure(now: number): void {
    this.failures += 1;
    const wasProbe = this.stateValue === 'half_open';
    this.probeInFlight = false;
    if (wasProbe || (this.stateValue === 'closed' && this.failures >= this.options.threshold)) {
      this.openedAt = now;
      this.move('open');
    }
  }

  private move(to: BreakerState): void {
    const from = this.stateValue;
    this.stateValue = to;
    this.onTransition({ from, to });
  }
}
