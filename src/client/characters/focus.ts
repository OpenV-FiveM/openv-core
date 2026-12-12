// Character select: which card is highlighted, so a scene can turn to that character. A hint only; never trusted.
let focused: number | null = null;
const listeners = new Set<(id: number | null) => void>();

const valid = (id: unknown): number | null =>
  typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null;

export function setFocus(id: unknown): void {
  // Every pick is passed on, the same card again included, so the scene always turns to it.
  focused = valid(id);
  for (const listener of listeners) {
    try {
      listener(focused);
    } catch (error) {
      console.error(`[characters] focus listener failed: ${String(error)}`);
    }
  }
}

/** Calls `listener` now and on every change; returns the remover. */
export function onFocus(listener: (id: number | null) => void): () => void {
  listeners.add(listener);
  listener(focused);
  return () => listeners.delete(listener);
}
