import { KERNEL_CLIENT_EXPORTS, type HandlerOutcome, type KernelClientExports } from '@openv/contracts';
import { err, InstanceTracker, ok } from '@openv/shared';
import { findEvent, findKeybind, findRpc, knownMessage } from '../../domain/rpc/catalog.ts';
import { onFocus, setFocus } from '../characters/focus.ts';
import {
  addKeybind,
  disableKeybinds,
  enableKeybinds,
  forgetResource,
  keyOf,
  onKeybind,
} from '../keybinds/registry.ts';
import { callServer, emitServer, registerEvent, registerRpc } from '../rpc/client.ts';
import { insideZones, isInside } from '../spatial/zones.ts';

// Client side of the SDK's export surface (Framework-V `fv-core/src/client/api/install.ts`).
type WithResource<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (resource: string, ...args: A) => R : never;
};

const owned = new Map<string, (() => void)[]>();
const track = (resource: string, remove: () => void) =>
  owned.set(resource, [...(owned.get(resource) ?? []), remove]);

const instances = new InstanceTracker();

function release(resource: string): void {
  for (const remove of owned.get(resource) ?? []) remove();
  owned.delete(resource);
  forgetResource(resource);
}

on('onClientResourceStop', (resource: string) => {
  if (instances.stopped(resource)) release(resource);
});

const unwrap = async (resource: string, name: string, outcome: Promise<HandlerOutcome>) => {
  const result = await outcome;
  if (!result.ok) throw new Error(`handler in ${resource} failed for ${name}`);
  return result.value;
};

const clientApi: WithResource<KernelClientExports> = {
  sdkHello(resource, instance) {
    if (instances.hello(resource, String(instance))) release(resource);
  },
  async rpcCall(_resource, name, input) {
    const def = findRpc(name);
    if (!def) return { ok: false, error: 'no_handler' };
    if (!def.input.safeParse(input).success) return { ok: false, error: 'invalid_input' };
    return callServer(def, input as never);
  },
  rpcEmit(_resource, name, payload) {
    const def = findEvent(name);
    if (!def) return err(knownMessage(name) ? 'wrong_kind' : 'unknown_name');
    emitServer(def, payload as never);
    return ok(true);
  },
  rpcRegister(resource, name, handler) {
    const def = findRpc(name);
    if (!def) return err(knownMessage(name) ? 'wrong_kind' : 'unknown_name');
    track(
      resource,
      registerRpc(def, (input) => unwrap(resource, name, handler(input)) as never),
    );
    return ok(true);
  },
  rpcOn(resource, name, handler) {
    const def = findEvent(name);
    if (!def) return err(knownMessage(name) ? 'wrong_kind' : 'unknown_name');
    track(
      resource,
      registerEvent(def, async (payload) => void (await unwrap(resource, name, handler(payload)))),
    );
    return ok(true);
  },
  zonesInside: () => insideZones(),
  zonesContain: (_resource, id) => isInside(id),
  keybindAdd(resource, id, down, up) {
    const def = findKeybind(id);
    if (!def) return err('unknown_name');
    addKeybind(resource, def, down, up);
    return ok(true);
  },
  keybindOn(resource, id, edge, handler) {
    const def = findKeybind(id);
    if (!def) return err('unknown_name');
    onKeybind(resource, def, edge === 'up' ? 'up' : 'down', handler);
    return ok(true);
  },
  keybindsDisable: (_resource, ids) => disableKeybinds(Array.isArray(ids) ? ids.map(String) : null),
  keybindsEnable: () => enableKeybinds(),
  keybindKey: (_resource, id) => keyOf(id),
  characterFocus: (_resource, id) => setFocus(id),
  characterOnFocus(resource, handler) {
    if (typeof handler === 'function') track(resource, onFocus(handler));
  },
};

const register = exports as unknown as (name: string, fn: (...args: unknown[]) => unknown) => void;
const api = clientApi as unknown as Record<string, (resource: string, ...args: unknown[]) => unknown>;
for (const name of KERNEL_CLIENT_EXPORTS) {
  register(name, (...args: unknown[]) => api[name]!(GetInvokingResource() || 'unknown', ...args));
}
