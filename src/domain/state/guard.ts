import { STATE_KEY_PATTERN, STATE_MAX_VALUE_CHARS, type Result, type StateFailure } from '@openv/contracts';
import { err, ok } from '@openv/shared';

// Framework-V `fv-core/src/server/state/managers/guard.ts`, with OpenV's rule that a second writer is refused.

/** msgpack has no `undefined`: a cleared key reads back as `null` or `undefined`, so both encode the same. */
export function encodeState(value: unknown): string | null {
  try {
    return JSON.stringify(value ?? null) ?? null;
  } catch {
    return null;
  }
}

export class StateBook {
  private readonly owners = new Map<string, string>();
  private readonly bags = new Map<string, Map<string, string>>();

  /** Checks the key and value and claims the key for `resource`; returns the encoded value to remember. */
  claim(resource: string, key: string, value: unknown): Result<string, StateFailure> {
    if (!STATE_KEY_PATTERN.test(key)) return err('invalid_key');
    const json = encodeState(value);
    if (json === null || json.length > STATE_MAX_VALUE_CHARS) return err('too_large');
    const owner = this.owners.get(key);
    if (owner !== undefined && owner !== resource) return err('not_owner', `${key} is written by ${owner}`);
    this.owners.set(key, resource);
    return ok(json);
  }

  remember(bag: string, key: string, json: string): void {
    let values = this.bags.get(bag);
    if (!values) this.bags.set(bag, (values = new Map()));
    values.set(key, json);
  }

  /** The value to put back when `value` differs from the server's last write; `null` when it is fine or unguarded. */
  check(bag: string, key: string, value: unknown): string | null {
    const json = this.bags.get(bag)?.get(key);
    if (json === undefined || encodeState(value) === json) return null;
    return json;
  }

  values(bag: string): ReadonlyMap<string, string> {
    return this.bags.get(bag) ?? new Map();
  }

  forgetBag(bag: string): void {
    this.bags.delete(bag);
  }

  /** A restarted resource can claim its keys again; the values stay guarded until it writes them. */
  releaseOwner(resource: string): void {
    for (const [key, owner] of this.owners) if (owner === resource) this.owners.delete(key);
  }
}
