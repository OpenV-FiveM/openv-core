/**
 * Tells a restart from a stop. FXServer runs a restarted resource's new scripts, and their export calls, before the
 * kernel sees the old instance's stop event; teardown by resource name would then also remove the new instance's
 * registrations. The SDK says hello with a token per instance: a new token releases the old instance's things at
 * once, and the late stop event is skipped.
 */
export class InstanceTracker {
  private readonly current = new Map<string, string>();
  private readonly renewed = new Set<string>();

  /** True when this is a new instance of a resource seen before: release its previous instance now. */
  hello(resource: string, instance: string): boolean {
    const known = this.current.get(resource);
    this.current.set(resource, instance);
    if (known === undefined || known === instance) return false;
    this.renewed.add(resource);
    return true;
  }

  /** On the stop event: true when the resource's things should be released (false for a late restart stop). */
  stopped(resource: string): boolean {
    if (this.renewed.delete(resource)) return false;
    this.current.delete(resource);
    return true;
  }
}
