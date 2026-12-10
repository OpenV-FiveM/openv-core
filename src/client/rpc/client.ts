import {
  eventMessageSchema,
  NET_EVENTS,
  RPC_DEFAULTS,
  rpcReplySchema,
  rpcRequestSchema,
  type CallResult,
  type EventDefinition,
  type RpcDefinition,
  type RpcReply,
} from '@openv/contracts';
import type { z } from 'zod/mini';
import { PendingCalls } from '../../domain/rpc/pending.ts';
import { payloadSize } from '../../domain/rpc/throttle.ts';
import { createLogger } from '../../runtime/log.ts';

// Client half of the multiplexer (Framework-V fv-core/src/client/events/). The server re-checks everything.

const log = createLogger('rpc');
const SERVER = 'server';
const LATENT_BYTES_PER_SECOND = 64_000;

type Handler = (input: unknown) => unknown;
const rpcs = new Map<string, { def: RpcDefinition; handler: Handler }>();
const events = new Map<string, { def: EventDefinition; handler: Handler }[]>();
const pending = new PendingCalls({
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});

function send(netEvent: string, message: unknown): void {
  if (payloadSize(message) > RPC_DEFAULTS.latentThresholdBytes) {
    TriggerLatentServerEvent(netEvent, LATENT_BYTES_PER_SECOND, message);
  } else {
    emitNet(netEvent, message);
  }
}

onNet(NET_EVENTS.rpc, async (raw: unknown) => {
  const request = rpcRequestSchema.safeParse(raw);
  if (!request.success) return;
  const { id, name, payload } = request.data;
  const reply = (message: RpcReply) => send(NET_EVENTS.rpcReply, message);

  const entry = rpcs.get(name);
  if (!entry) return reply({ id, ok: false, error: 'no_handler' });
  const input = entry.def.input.safeParse(payload);
  if (!input.success) return reply({ id, ok: false, error: 'invalid_input' });
  try {
    reply({ id, ok: true, data: await entry.handler(input.data) });
  } catch (error) {
    log.error('rpc handler failed', { name, error });
    reply({ id, ok: false, error: 'handler_error' });
  }
});

onNet(NET_EVENTS.rpcReply, (raw: unknown) => {
  const parsed = rpcReplySchema.safeParse(raw);
  if (!parsed.success) return;
  const m = parsed.data;
  pending.settle(SERVER, m.id, m.ok ? { ok: true, data: m.data } : { ok: false, error: m.error });
});

onNet(NET_EVENTS.event, (raw: unknown) => {
  const message = eventMessageSchema.safeParse(raw);
  if (!message.success) return;
  for (const entry of events.get(message.data.name) ?? []) {
    const parsed = entry.def.payload.safeParse(message.data.payload);
    if (!parsed.success) continue;
    Promise.resolve()
      .then(() => entry.handler(parsed.data))
      .catch((error: unknown) => log.error('event handler failed', { name: message.data.name, error }));
  }
});

export function registerRpc<D extends RpcDefinition>(
  def: D,
  handler: (input: z.output<D['input']>) => z.input<D['output']> | Promise<z.input<D['output']>>,
): () => void {
  const entry = { def, handler: handler as Handler };
  rpcs.set(def.name, entry);
  return () => {
    if (rpcs.get(def.name) === entry) rpcs.delete(def.name);
  };
}

export function registerEvent<D extends EventDefinition>(
  def: D,
  handler: (payload: z.output<D['payload']>) => void | Promise<void>,
): () => void {
  const entry = { def, handler: handler as Handler };
  events.set(def.name, [...(events.get(def.name) ?? []), entry]);
  return () =>
    events.set(
      def.name,
      (events.get(def.name) ?? []).filter((e) => e !== entry),
    );
}

export async function callServer<D extends RpcDefinition>(
  def: D,
  input: z.input<D['input']>,
): Promise<CallResult<z.output<D['output']>>> {
  const { id, result } = pending.create(SERVER, def.timeoutMs ?? RPC_DEFAULTS.callTimeoutMs);
  send(NET_EVENTS.rpc, { id, name: def.name, payload: input });
  return (await result) as CallResult<z.output<D['output']>>;
}

export function emitServer<D extends EventDefinition>(def: D, payload: z.input<D['payload']>): void {
  send(NET_EVENTS.event, { name: def.name, payload });
}
