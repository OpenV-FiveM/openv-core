import type { ConfigChange } from '@openv/contracts';

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain => typeof v === 'object' && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Default with the stored overlay on top. Objects merge field by field; arrays and scalars replace. */
export function mergeDefaults(defaults: unknown, overlay: unknown): unknown {
  if (overlay === undefined) return defaults;
  if (!isPlain(defaults) || !isPlain(overlay)) return overlay;
  const out: Plain = { ...defaults };
  for (const [k, v] of Object.entries(overlay)) out[k] = mergeDefaults(defaults[k], v);
  return out;
}

/** What a full value differs by from the default, so improved defaults reach every untouched field. */
export function overlayOf(defaults: unknown, value: unknown): unknown {
  if (defaults === undefined) return value;
  if (!isPlain(defaults) || !isPlain(value)) return same(defaults, value) ? undefined : value;
  const out: Plain = {};
  for (const [k, v] of Object.entries(value)) {
    const diff = overlayOf(defaults[k], v);
    if (diff !== undefined) out[k] = diff;
  }
  return out;
}

/** Field-level differences between two values. */
export function diffValues(before: unknown, after: unknown, path = ''): ConfigChange[] {
  if (isPlain(before) && isPlain(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    return keys.flatMap((k) => diffValues(before[k], after[k], path ? `${path}.${k}` : k));
  }
  return same(before, after) ? [] : [{ path: path || '(value)', before, after }];
}

/** Next version for a key: one above the highest ever written, so history is never reused. */
export const nextVersion = (versions: readonly number[]): number => Math.max(0, ...versions) + 1;
