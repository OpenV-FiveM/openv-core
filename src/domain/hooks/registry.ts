export interface HookEntry<F> {
  id: number;
  name: string;
  handler: F;
  priority: number;
  resource: string;
}

/** Handlers per hook, lower priority first and registration order within a priority. */
export class HookRegistry<F> {
  private readonly hooks = new Map<string, HookEntry<F>[]>();
  private nextId = 1;

  add(name: string, handler: F, priority: number, resource: string): number {
    const entry = { id: this.nextId++, name, handler, priority, resource };
    const list = [...(this.hooks.get(name) ?? []), entry];
    list.sort((a, b) => a.priority - b.priority || a.id - b.id);
    this.hooks.set(name, list);
    return entry.id;
  }

  /** Removes one handler, only for the resource that added it. */
  remove(id: number, resource: string): boolean {
    for (const [name, list] of this.hooks) {
      const index = list.findIndex((e) => e.id === id && e.resource === resource);
      if (index === -1) continue;
      list.splice(index, 1);
      if (list.length === 0) this.hooks.delete(name);
      return true;
    }
    return false;
  }

  removeResource(resource: string): number {
    let removed = 0;
    for (const [name, list] of this.hooks) {
      const kept = list.filter((e) => e.resource !== resource);
      removed += list.length - kept.length;
      if (kept.length === 0) this.hooks.delete(name);
      else this.hooks.set(name, kept);
    }
    return removed;
  }

  /** A copy, so handlers that join or leave while a hook runs don't change this run. */
  handlers(name: string): HookEntry<F>[] {
    return [...(this.hooks.get(name) ?? [])];
  }

  counts(): [string, number][] {
    return [...this.hooks].map(([name, list]) => [name, list.length]);
  }
}
