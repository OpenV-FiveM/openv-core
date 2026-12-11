import { randomBytes } from 'node:crypto';
import {
  REALTIME_CONVARS,
  REALTIME_TICKET_TTL_MS,
  REALTIME_TOPICS,
  sidecarToLinkSchema,
  type AccountId,
  type CorrelationId,
  type LinkToSidecar,
  type LiveEvent,
  type RealtimeTopic,
  type SessionId,
  type TelemetryEvent,
} from '@openv/contracts';
import type { z } from 'zod/mini';
import { kernel } from '../kernel.ts';
import { createLogger } from '../log.ts';
import { check } from '../rbac/rbac.ts';
import { onRecord, record } from '../telemetry/telemetry.ts';

// docs/06-realtime-sidecar.md: openv-core connects out to the sidecar and stays the one that decides.

export type LinkState = 'off' | 'unsupported' | 'connecting' | 'connected' | 'unreachable';

const SELF = GetCurrentResourceName();
const log = createLogger('realtime');
const url = GetConvar(REALTIME_CONVARS.url.name, REALTIME_CONVARS.url.default).trim();
const secret = GetConvar(REALTIME_CONVARS.secret.name, REALTIME_CONVARS.secret.default).trim();
const publicUrl =
  GetConvar(REALTIME_CONVARS.publicUrl.name, REALTIME_CONVARS.publicUrl.default).trim() || url;

let state: LinkState =
  !url || !secret ? 'off' : typeof globalThis.WebSocket !== 'function' ? 'unsupported' : 'connecting';
let socket: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
let backoff = 1_000;
let stopped = false;
let lastError: string | null = null;
const interest = new Set<RealtimeTopic>();
/** Sessions that hold a ticket or a connection, with the topics they were last given. */
const viewers = new Map<SessionId, { accountId: AccountId; topics: RealtimeTopic[] }>();

export const linkStatus = () => ({ state, url, lastError, viewers: viewers.size });

/** Some screen receives this topic now (the sidecar's last `interest`). */
export const wants = (topic: RealtimeTopic): boolean => state === 'connected' && interest.has(topic);

/** Sends to every screen holding the topic. `data` must match the topic's schema in contracts. */
export function publish<T extends RealtimeTopic>(
  topic: T,
  data: z.infer<(typeof REALTIME_TOPICS)[T]['schema']>,
): void {
  if (wants(topic)) send({ type: 'publish', topic, data });
}

function send(message: LinkToSidecar): boolean {
  if (state !== 'connected' || !socket) return false;
  socket.send(JSON.stringify(message));
  return true;
}

function connect(): void {
  retry = null;
  if (stopped) return;
  const ws = new WebSocket(url);
  socket = ws;
  ws.addEventListener('open', () =>
    ws.send(JSON.stringify({ type: 'hello', secret } satisfies LinkToSidecar)),
  );
  ws.addEventListener('message', (e) => receive(String(e.data)));
  ws.addEventListener('error', () => {
    lastError = 'could not reach it';
  });
  ws.addEventListener('close', (e) => {
    if (socket !== ws) return;
    socket = null;
    interest.clear();
    if (state === 'connected') log.warn('lost the live updates service', { code: e.code });
    state = 'unreachable';
    if (e.code === 4001) lastError = 'it refused the secret';
    if (stopped) return;
    retry = setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 30_000);
  });
}

function receive(raw: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  const message = sidecarToLinkSchema.safeParse(parsed);
  if (!message.success) return;
  const m = message.data;
  if (m.type === 'welcome') {
    state = 'connected';
    backoff = 1_000;
    lastError = null;
    log.info('connected to the live updates service', { url });
  } else if (m.type === 'interest') {
    interest.clear();
    for (const t of m.topics) interest.add(t);
  } else {
    record('realtime:ticketRefused', {
      correlationId: kernel.newId() as CorrelationId,
      data: { reason: m.reason, count: m.count },
    });
  }
}

async function topicsFor(accountId: AccountId): Promise<RealtimeTopic[]> {
  const out: RealtimeTopic[] = [];
  for (const [topic, def] of Object.entries(REALTIME_TOPICS) as [RealtimeTopic, { node: string }][]) {
    if ((await check({ console: false, accountId }, def.node)).allowed) out.push(topic);
  }
  return out;
}

/** A single-use ticket for this session, telling the sidecar which topics it may receive. */
export async function mintTicket(
  sessionId: SessionId,
  accountId: AccountId,
): Promise<
  | { ok: true; value: { url: string; ticket: string; topics: RealtimeTopic[] } }
  | { ok: false; reason: 'off' | 'unavailable' | 'nothing' }
> {
  if (state === 'off' || state === 'unsupported') return { ok: false, reason: 'off' };
  if (state !== 'connected') return { ok: false, reason: 'unavailable' };
  const topics = await topicsFor(accountId);
  if (topics.length === 0) return { ok: false, reason: 'nothing' };
  const ticket = randomBytes(32).toString('base64url');
  const sent = send({
    type: 'ticket',
    ticket,
    sessionId,
    accountId: Number(accountId),
    topics,
    expiresAt: kernel.now() + REALTIME_TICKET_TTL_MS,
  });
  if (!sent) return { ok: false, reason: 'unavailable' };
  viewers.set(sessionId, { accountId, topics });
  return { ok: true, value: { url: publicUrl, ticket, topics } };
}

async function refreshTopics(): Promise<void> {
  for (const [sessionId, viewer] of viewers) {
    const topics = await topicsFor(viewer.accountId);
    if (topics.join() === viewer.topics.join()) continue;
    viewer.topics = topics;
    send({ type: 'topics', sessionId, topics });
  }
}

function live(event: TelemetryEvent): LiveEvent {
  const data = event.data === null ? null : JSON.stringify(event.data);
  return {
    stream: event.stream,
    name: event.name,
    correlationId: event.correlationId,
    actor: event.actor,
    subject: event.subject,
    data: data && data.length > 2000 ? `${data.slice(0, 2000)}…` : data,
    at: event.at,
  };
}

const unlisten = onRecord((event) => {
  if (state !== 'connected') return;
  if (event.name === 'session:ended' && event.sessionId && viewers.delete(event.sessionId))
    send({ type: 'end', sessionId: event.sessionId });
  const roles = event.name === 'config:published' && event.subject?.startsWith('rbac.roles:');
  if (viewers.size > 0 && (event.name.startsWith('rbac:') || roles)) void refreshTopics();
  publish('telemetry', live(event));
});

if (state === 'connecting') connect();
else if (state === 'unsupported') log.warn('this FXServer has no WebSocket client, so live updates stay off');

kernel.teardown.track({ resource: SELF }, 'realtime: link', () => {
  stopped = true;
  unlisten();
  if (retry) clearTimeout(retry);
  socket?.close(1000, 'openv-core stopping');
  socket = null;
});
