import {
  eventMessageSchema,
  NET_EVENTS,
  RPC_DEFAULTS,
  rpcReplySchema,
  rpcRequestSchema,
  type CallResult,
  type CorrelationId,
  type EventDefinition,
  type RpcContext,
  type RpcDefinition,
  type RpcFailure,
  type RpcReply,
  type Session,
  type SessionId,
  type SessionState,
} from '@openv/contracts';
import type { z } from 'zod/mini';
import { PendingCalls } from '../../domain/rpc/pending.ts';
import { RateLimiter } from '../../domain/rpc/ratelimit.ts';
import { LogThrottle, payloadSize } from '../../domain/rpc/throttle.ts';
import { TimedActions } from '../../domain/rpc/timed.ts';
import { kernel } from '../kernel.ts';
import { createLogger } from '../log.ts';
import { check } from '../rbac/rbac.ts';
import { record } from '../telemetry/telemetry.ts';

/**
 * The RPC multiplexer, server side (docs/02-core-kernel-spec.md §7). Pattern: Framework-V
 * `fv-core/src/server/events/` (controllers/net.ts, managers/*, services/transport.ts), plus OpenV's session
 * resolution, schema checks, token buckets, server-generated correlation ids and server-timed actions.
 */

const log = createLogger('rpc');
const SELF = GetCurrentResourceName();
const LATENT_BYTES_PER_SECOND = 128_000;

type RpcHandler<D extends RpcDefinition> = (
  input: z.output<D['input']>,
  ctx: RpcContext,
) => z.input<D['output']> | Promise<z.input<D['output']>>;
type EventHandler<D extends EventDefinition> = (
  payload: z.output<D['payload']>,
  ctx: RpcContext,
) => void | Promise<void>;

interface RpcEntry {
  def: RpcDefinition;
  handler: RpcHandler<RpcDefinition>;
  resource: string;
}
interface EventEntry {
  def: EventDefinition;
  handler: EventHandler<EventDefinition>;
  resource: string;
}

const rpcs = new Map<string, RpcEntry>();
const events = new Map<string, EventEntry[]>();
const limiter = new RateLimiter();
const timed = new TimedActions();
const pending = new PendingCalls(kernel.timers);
const rejections = new LogThrottle();

// ---------------------------------------------------------------- transport

/** Large messages go out as latent events so they don't block the network thread (Framework-V transport.ts). */
function send(netEvent: string, source: number, message: unknown): void {
  if (payloadSize(message) > RPC_DEFAULTS.latentThresholdBytes) {
    TriggerLatentClientEvent(netEvent, source, LATENT_BYTES_PER_SECOND, message);
  } else {
    emitNet(netEvent, source, message);
  }
}

const reply = (source: number, message: RpcReply) => send(NET_EVENTS.rpcReply, source, message);

/** Every rejection is logged, at most once per 10 s per kind, with how many were suppressed in between. */
function reject(failure: RpcFailure, who: string, fields: Record<string, unknown>): void {
  const suppressed = rejections.hit(`${who}|${failure}|${String(fields.name ?? '')}`, kernel.now());
  if (suppressed === null) return;
  const line = { failure, ...fields, ...(suppressed > 0 ? { suppressed } : {}) };
  if (failure === 'handler_error' || failure === 'invalid_output') log.error('call failed', line);
  else log.warn('call rejected', line);
  const sessionId = (fields.sessionId as SessionId | undefined) ?? null;
  const session = sessionId ? kernel.sessions.get(sessionId) : null;
  record('rpc:rejected', {
    correlationId: (fields.correlationId as CorrelationId | undefined) ?? (kernel.newId() as CorrelationId),
    actor: session ? `account:${session.account.id}` : null,
    subject: typeof fields.name === 'string' ? fields.name : null,
    sessionId,
    data: { failure, ...(suppressed > 0 ? { suppressed } : {}) },
  });
}

// ---------------------------------------------------------------- boundary checks

const LIVE: ReadonlySet<SessionState> = new Set(['joined', 'selecting', 'active']);

function liveSession(source: number): Session | null {
  const session = kernel.sessions.bySourceId(source);
  return session && LIVE.has(session.state) ? session : null;
}

function contextFor(session: Session, name: string): RpcContext {
  const { sessionId } = session;
  return {
    source: session.source,
    sessionId,
    accountId: session.account.id,
    characterId: session.characterId,
    principal:
      session.characterId === null ? `account:${session.account.id}` : `character:${session.characterId}`,
    correlationId: kernel.newId() as CorrelationId,
    name,
    startTimedAction: (key, durationMs) => timed.start(sessionId, key, durationMs, kernel.now()),
    completeTimedAction: (key) => timed.complete(sessionId, key, kernel.now()),
  };
}

type Checked = { ok: true; session: Session; payload: unknown } | { ok: false; error: RpcFailure };

function admit(source: number, name: string, payload: unknown): Checked {
  const size = payloadSize(payload);
  if (size > RPC_DEFAULTS.maxPayloadBytes) {
    reject('payload_too_large', `source:${source}`, { name, source, size });
    return { ok: false, error: 'payload_too_large' };
  }
  const session = liveSession(source);
  if (!session) {
    reject('no_session', `source:${source}`, { name, source });
    return { ok: false, error: 'no_session' };
  }
  if (!limiter.allow(session.sessionId, '*', RPC_DEFAULTS.sessionLimit, kernel.now())) {
    reject('rate_limited', session.sessionId, { name: '*', sessionId: session.sessionId });
    return { ok: false, error: 'rate_limited' };
  }
  return { ok: true, session, payload };
}

// ---------------------------------------------------------------- incoming

async function handleRpc(source: number, raw: unknown): Promise<void> {
  const request = rpcRequestSchema.safeParse(raw);
  if (!request.success) {
    reject('invalid_request', `source:${source}`, { source });
    const id = (raw as { id?: unknown } | null)?.id;
    if (Number.isSafeInteger(id) && (id as number) > 0)
      reply(source, { id: id as number, ok: false, error: 'invalid_request' });
    return;
  }
  const { id, name, payload, clientRef } = request.data;
  const fail = (error: RpcFailure) => reply(source, { id, ok: false, error });

  const admitted = admit(source, name, payload);
  if (!admitted.ok) return fail(admitted.error);
  const { session } = admitted;

  const entry = rpcs.get(name);
  if (!entry) {
    reject('no_handler', session.sessionId, { name, sessionId: session.sessionId });
    return fail('no_handler');
  }
  if (!limiter.allow(session.sessionId, name, entry.def.rateLimit ?? RPC_DEFAULTS.rpcLimit, kernel.now())) {
    reject('rate_limited', session.sessionId, { name, sessionId: session.sessionId });
    return fail('rate_limited');
  }
  if (
    entry.def.permission &&
    !(await check({ console: false, accountId: session.account.id }, entry.def.permission)).allowed
  ) {
    reject('forbidden', session.sessionId, {
      name,
      sessionId: session.sessionId,
      node: entry.def.permission,
    });
    return fail('forbidden');
  }
  const input = entry.def.input.safeParse(payload);
  if (!input.success) {
    reject('invalid_input', session.sessionId, { name, sessionId: session.sessionId });
    return fail('invalid_input');
  }

  const ctx = contextFor(session, name);
  let result: unknown;
  try {
    result = await entry.handler(input.data, ctx);
  } catch (error) {
    reject('handler_error', session.sessionId, { name, correlationId: ctx.correlationId, clientRef, error });
    return fail('handler_error');
  }
  const output = entry.def.output.safeParse(result);
  if (!output.success) {
    reject('invalid_output', session.sessionId, { name, correlationId: ctx.correlationId });
    return fail('invalid_output');
  }
  reply(source, { id, ok: true, data: output.data });
}

async function handleEvent(source: number, raw: unknown): Promise<void> {
  const message = eventMessageSchema.safeParse(raw);
  if (!message.success) return reject('invalid_request', `source:${source}`, { source });
  const { name, payload } = message.data;

  const admitted = admit(source, name, payload);
  if (!admitted.ok) return;
  const { session } = admitted;

  const list = events.get(name);
  if (!list?.length) return reject('no_handler', session.sessionId, { name, sessionId: session.sessionId });
  const { def } = list[0]!;
  if (!limiter.allow(session.sessionId, name, def.rateLimit ?? RPC_DEFAULTS.eventLimit, kernel.now())) {
    return reject('rate_limited', session.sessionId, { name, sessionId: session.sessionId });
  }
  if (
    def.permission &&
    !(await check({ console: false, accountId: session.account.id }, def.permission)).allowed
  ) {
    return reject('forbidden', session.sessionId, {
      name,
      sessionId: session.sessionId,
      node: def.permission,
    });
  }
  const parsed = def.payload.safeParse(payload);
  if (!parsed.success)
    return reject('invalid_input', session.sessionId, { name, sessionId: session.sessionId });

  const ctx = contextFor(session, name);
  for (const entry of list) {
    Promise.resolve()
      .then(() => entry.handler(parsed.data, ctx))
      .catch((error: unknown) =>
        reject('handler_error', session.sessionId, {
          name,
          correlationId: ctx.correlationId,
          resource: entry.resource,
          error,
        }),
      );
  }
}

function handleReply(source: number, raw: unknown): void {
  const session = liveSession(source);
  if (!session) return;
  if (!limiter.allow(session.sessionId, '*', RPC_DEFAULTS.sessionLimit, kernel.now())) return;
  const parsed = rpcReplySchema.safeParse(raw);
  if (!parsed.success) return reject('invalid_request', session.sessionId, { sessionId: session.sessionId });
  const message = parsed.data;
  const result: CallResult = message.ok
    ? { ok: true, data: message.data }
    : { ok: false, error: message.error };
  // Late, duplicate or someone else's reply: ignored.
  pending.settle(session.sessionId, message.id, result);
}

// The `source` global is only valid synchronously inside the handler.
onNet(NET_EVENTS.rpc, (raw: unknown) => {
  const src = Number(source);
  handleRpc(src, raw).catch((error: unknown) => log.error('rpc pipeline crashed', { error }));
});
onNet(NET_EVENTS.event, (raw: unknown) => {
  const src = Number(source);
  handleEvent(src, raw).catch((error: unknown) => log.error('event pipeline crashed', { error }));
});
onNet(NET_EVENTS.rpcReply, (raw: unknown) => handleReply(Number(source), raw));

// ---------------------------------------------------------------- kernel API

/** Registers the handler for an RPC. One handler per name; a second registration replaces the first, loudly. */
export function registerRpc<D extends RpcDefinition>(
  def: D,
  handler: RpcHandler<D>,
  resource = SELF,
): () => void {
  const existing = rpcs.get(def.name);
  // The same resource registering again is a restart (its old instance is released right after).
  if (existing && existing.resource !== resource)
    log.error('RPC handler replaced', { name: def.name, previous: existing.resource, next: resource });
  const entry: RpcEntry = { def, handler: handler as RpcHandler<RpcDefinition>, resource };
  rpcs.set(def.name, entry);
  const remove = () => {
    if (rpcs.get(def.name) === entry) rpcs.delete(def.name);
  };
  kernel.teardown.track({ resource }, `rpc: ${def.name}`, remove);
  return remove;
}

/** Adds a handler for a client event. Several handlers may listen; the first registration's schema applies. */
export function registerEvent<D extends EventDefinition>(
  def: D,
  handler: EventHandler<D>,
  resource = SELF,
): () => void {
  const entry: EventEntry = { def, handler: handler as EventHandler<EventDefinition>, resource };
  events.set(def.name, [...(events.get(def.name) ?? []), entry]);
  const remove = () => {
    const kept = (events.get(def.name) ?? []).filter((e) => e !== entry);
    if (kept.length) events.set(def.name, kept);
    else events.delete(def.name);
  };
  kernel.teardown.track({ resource }, `event: ${def.name}`, remove);
  return remove;
}

export async function callClient<D extends RpcDefinition>(
  def: D,
  sessionId: SessionId,
  input: z.input<D['input']>,
): Promise<CallResult<z.output<D['output']>>> {
  const session = kernel.sessions.get(sessionId);
  if (!session || !LIVE.has(session.state)) return { ok: false, error: 'dropped' };
  const { id, result } = pending.create(sessionId, def.timeoutMs ?? RPC_DEFAULTS.callTimeoutMs);
  send(NET_EVENTS.rpc, session.source, { id, name: def.name, payload: def.input.parse(input) });

  const answer = await result;
  if (!answer.ok) return answer;
  const output = def.output.safeParse(answer.data);
  if (!output.success) {
    reject('invalid_output', sessionId, { name: def.name, sessionId });
    return { ok: false, error: 'invalid_output' };
  }
  return { ok: true, data: output.data as z.output<D['output']> };
}

export function emitClient<D extends EventDefinition>(
  def: D,
  sessionId: SessionId,
  payload: z.input<D['payload']>,
): void {
  const session = kernel.sessions.get(sessionId);
  if (!session || !LIVE.has(session.state)) return;
  send(NET_EVENTS.event, session.source, { name: def.name, payload: def.payload.parse(payload) });
}

/** Called when a session ends: pending calls fail with `dropped`, buckets and timed actions are forgotten. */
export function forgetSession(sessionId: SessionId): void {
  pending.failOwner(sessionId, 'dropped');
  limiter.forgetSession(sessionId);
  timed.forgetSession(sessionId);
  rejections.forget(`${sessionId}|`);
}

/** For SDK handlers, whose context crosses a resource boundary as plain data. */
export const startTimedAction = (sessionId: SessionId, key: string, durationMs: number): void =>
  timed.start(sessionId, key, durationMs, kernel.now());
export const completeTimedAction = (sessionId: SessionId, key: string) =>
  timed.complete(sessionId, key, kernel.now());
