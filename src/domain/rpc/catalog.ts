import * as contracts from '@openv/contracts';
import type { EventDefinition, KeybindDefinition, RpcDefinition } from '@openv/contracts';

/** Every RPC and event in @openv/contracts by name: modules register by name, the kernel keeps the schemas. */
const catalog = new Map<string, RpcDefinition | EventDefinition>();
for (const value of Object.values(contracts)) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
  for (const entry of Object.values(value as Record<string, unknown>)) {
    const def = entry as Partial<RpcDefinition | EventDefinition> | null;
    if (
      def &&
      typeof def === 'object' &&
      (def.kind === 'rpc' || def.kind === 'event') &&
      typeof def.name === 'string'
    )
      catalog.set(def.name, def as RpcDefinition | EventDefinition);
  }
}

export const findRpc = (name: string): RpcDefinition | undefined => {
  const def = catalog.get(name);
  return def?.kind === 'rpc' ? def : undefined;
};
export const findEvent = (name: string): EventDefinition | undefined => {
  const def = catalog.get(name);
  return def?.kind === 'event' ? def : undefined;
};
export const knownMessage = (name: string): boolean => catalog.has(name);

/** Every declared keybind by id. */
const keybinds = new Map<string, KeybindDefinition>();
for (const value of Object.values(contracts)) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
  for (const entry of Object.values(value as Record<string, unknown>)) {
    const def = entry as Partial<KeybindDefinition> | null;
    if (def && typeof def === 'object' && def.kind === 'keybind' && typeof def.id === 'string')
      keybinds.set(def.id, def as KeybindDefinition);
  }
}

export const findKeybind = (id: string): KeybindDefinition | undefined => keybinds.get(id);
export const allKeybinds = (): KeybindDefinition[] => [...keybinds.values()];
