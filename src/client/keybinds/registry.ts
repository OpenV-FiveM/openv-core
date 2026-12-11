import { CHARACTER_STATE_KEY, KERNEL_KEYBINDS, type KeybindDefinition, type KeyEdge } from '@openv/contracts';
import { keyName } from '../../domain/keybinds/keys.ts';

// docs/reference/keybinds.md. Pattern: Framework-V `fv-core/src/client/keybinds/managers/registry.ts`. Binds only fire
// while a character is in play.

interface Bind {
  registered: boolean;
  /** Owner → handler; listeners get `<resource>#<n>`, so a stopped resource's handlers can be dropped. */
  down: Map<string, () => void>;
  up: Map<string, () => void>;
}

const binds = new Map<string, Bind>();
let listeners = 0;
let allDisabled = false;
let disabled = new Set<string>();

const inPlay = () => Boolean(LocalPlayer.state[CHARACTER_STATE_KEY]);
const isDisabled = (id: string) => allDisabled || disabled.has(id);
const empty = (): Bind => ({ registered: false, down: new Map(), up: new Map() });

function trigger(id: string, edge: KeyEdge): void {
  const bind = binds.get(id);
  if (!bind?.registered || !inPlay() || isDisabled(id)) return;
  for (const [owner, handler] of bind[edge]) {
    try {
      handler();
    } catch (error) {
      console.log(`[keybinds] handler for ${id} (${owner}) failed: ${String(error)}`);
    }
  }
}

/** Creates the key mapping once; it stays for the session, as FiveM can't remove one. */
function ensureMapped(def: KeybindDefinition): Bind {
  const bind = binds.get(def.id) ?? empty();
  binds.set(def.id, bind);
  if (bind.registered) return bind;
  bind.registered = true;
  RegisterCommand(`+${def.id}`, () => trigger(def.id, 'down'), false);
  RegisterCommand(`-${def.id}`, () => trigger(def.id, 'up'), false);
  RegisterKeyMapping(`+${def.id}`, def.description, def.pad, def.key);
  return bind;
}

export function addKeybind(
  resource: string,
  def: KeybindDefinition,
  down: (() => void) | null,
  up: (() => void) | null,
): void {
  const bind = ensureMapped(def);
  if (down) bind.down.set(resource, down);
  else bind.down.delete(resource);
  if (up) bind.up.set(resource, up);
  else bind.up.delete(resource);
}

export function onKeybind(
  resource: string,
  def: KeybindDefinition,
  edge: KeyEdge,
  handler: () => void,
): void {
  listeners += 1;
  ensureMapped(def)[edge].set(`${resource}#${listeners}`, handler);
}

export function disableKeybinds(ids: string[] | null): void {
  if (ids === null) allDisabled = true;
  else disabled = new Set(ids);
}

export function enableKeybinds(): void {
  allDisabled = false;
  disabled = new Set();
}

export function keyOf(id: string): string | null {
  if (!binds.get(id)?.registered) return null;
  // The command hash with the top bit set is what the instructional-button native expects.
  // eslint-disable-next-line no-bitwise
  const hash = (GetHashKey(`+${id}`) | 0x80000000) >>> 0;
  return keyName(String(GetControlInstructionalButton(0, hash, true)));
}

export function forgetResource(resource: string): void {
  for (const bind of binds.values())
    for (const edge of ['down', 'up'] as const)
      for (const owner of [...bind[edge].keys()])
        if (owner === resource || owner.startsWith(`${resource}#`)) bind[edge].delete(owner);
}

for (const def of Object.values(KERNEL_KEYBINDS)) ensureMapped(def);
