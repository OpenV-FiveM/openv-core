import { HOOK_TIMEOUT_MS, HOOKS, type HandlerOutcome, type HookFailure, type Result } from '@openv/contracts';
import { err, ok } from '@openv/shared';
import { HookRegistry, type HookEntry } from '../../domain/hooks/registry.ts';
import { createLogger } from '../log.ts';

// docs/reference/sdk.md#hooks. Pattern: Framework-V `fv-core/src/server/hooks/managers/hooks.ts`, plus an owner
// per hook and a per-handler timeout.

export type HookHandler = (...args: unknown[]) => Promise<HandlerOutcome>;

const log = createLogger('hooks');
const registry = new HookRegistry<HookHandler>();
const TIMED_OUT = Symbol('timeout');

const known = (name: string): name is keyof typeof HOOKS => Object.hasOwn(HOOKS, name);

export function addHook(
  resource: string,
  name: string,
  handler: HookHandler,
  priority: number,
): Result<number, 'unknown_name'> {
  if (!known(name)) return err('unknown_name');
  return ok(registry.add(name, handler, Number.isFinite(priority) ? priority : 0, resource));
}

export const removeHook = (resource: string, id: number): boolean => registry.remove(id, resource);
export const removeHooksOf = (resource: string): number => registry.removeResource(resource);
export const hookCounts = () => registry.counts();

async function invoke(entry: HookEntry<HookHandler>, args: unknown[]): Promise<HandlerOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      entry.handler(...args),
      new Promise<typeof TIMED_OUT>(
        (resolve) => (timer = setTimeout(() => resolve(TIMED_OUT), HOOK_TIMEOUT_MS)),
      ),
    ]);
    if (outcome === TIMED_OUT) {
      log.warn('hook handler timed out', { hook: entry.name, resource: entry.resource, ms: HOOK_TIMEOUT_MS });
      return { ok: false };
    }
    if (!outcome.ok) log.warn('hook handler failed', { hook: entry.name, resource: entry.resource });
    return outcome;
  } catch (error) {
    // The owning resource stopped mid-call, or a kernel handler threw.
    log.error('hook handler failed', { hook: entry.name, resource: entry.resource, error });
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

function owned(resource: string, name: string): Result<true, HookFailure> {
  if (!known(name)) return err('unknown_name');
  return HOOKS[name] === resource ? ok(true) : err('not_owner');
}

/** Runs every handler in order; a failing or slow one is logged and skipped. */
export async function runHook(
  resource: string,
  name: string,
  args: unknown[],
): Promise<Result<true, HookFailure>> {
  const allowed = owned(resource, name);
  if (!allowed.ok) return allowed;
  for (const entry of registry.handlers(name)) await invoke(entry, args);
  return ok(true);
}

/** Every non-null result, in handler order. */
export async function collectHook(
  resource: string,
  name: string,
  args: unknown[],
): Promise<Result<unknown[], HookFailure>> {
  const allowed = owned(resource, name);
  if (!allowed.ok) return allowed;
  const results: unknown[] = [];
  for (const entry of registry.handlers(name)) {
    const outcome = await invoke(entry, args);
    // `undefined` arrives as `null` across resources: both mean "no result".
    if (outcome.ok && outcome.value !== undefined && outcome.value !== null) results.push(outcome.value);
  }
  return ok(results);
}
