import {
  TELEMETRY_CONVARS,
  TELEMETRY_EVENTS,
  type CorrelationId,
  type DiscordChannel,
  type LogEntry,
  type PrincipalId,
  type SessionId,
  type TelemetryEvent,
  type TelemetryEventName,
} from '@openv/contracts';
import { atLeast, BatchQueue, parseLevel } from '../../domain/telemetry/queue.ts';
import { insertEvents, insertLogs, type StoredLog } from '../db/telemetry.ts';
import { kernel } from '../kernel.ts';
import { setLogSink } from '../log.ts';
import { discordTimer, sendDiscord } from './discord.ts';

// docs/02-core-kernel-spec.md §8. Events and log lines are queued in memory and written in batches; a failed batch
// is put back, and only the oldest entries beyond the cap are dropped (counted for the doctor).

const FLUSH_EVERY_MS = 2_000;
const BATCH_SIZE = 500;
const EVENT_CAP = 50_000;
const LOG_CAP = 5_000;

const SELF = GetCurrentResourceName();
const events = new BatchQueue<TelemetryEvent>(EVENT_CAP);
const logs = new BatchQueue<StoredLog>(LOG_CAP);
const dbLevel = parseLevel(
  GetConvar(TELEMETRY_CONVARS.dbLogLevel.name, TELEMETRY_CONVARS.dbLogLevel.default),
  'warn',
);

const CHANNEL_OF: Partial<Record<TelemetryEventName, DiscordChannel>> = {
  'config:published': 'admin',
  'config:discarded': 'admin',
  'rbac:granted': 'admin',
  'rbac:revoked': 'admin',
  'rbac:roleAssigned': 'admin',
  'rbac:roleRemoved': 'admin',
  'rbac:overrideExpired': 'admin',
  'session:started': 'connection',
  'session:ended': 'connection',
  'rpc:rejected': 'security',
  'state:reverted': 'security',
  'state:refused': 'security',
};

export interface RecordInput {
  correlationId: CorrelationId;
  actor?: PrincipalId | null;
  subject?: string | null;
  sessionId?: SessionId | null;
  data?: Record<string, unknown> | null;
}

const listeners = new Set<(event: TelemetryEvent) => void>();

/** Hears every event as it is recorded (the realtime link). Returns the unsubscribe. */
export function onRecord(listener: (event: TelemetryEvent) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function record(name: TelemetryEventName, input: RecordInput): void {
  const event: TelemetryEvent = {
    stream: TELEMETRY_EVENTS[name],
    name,
    correlationId: input.correlationId,
    actor: input.actor ?? null,
    subject: input.subject ?? null,
    sessionId: input.sessionId ?? null,
    data: input.data ?? null,
    at: kernel.now(),
  };
  events.push(event);
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (error) {
      console.error('telemetry: a listener failed', error);
    }
  }
  const channel = CHANNEL_OF[name];
  if (channel) {
    sendDiscord(channel, {
      title: name,
      description: describe({
        actor: event.actor,
        subject: event.subject,
        ...event.data,
        correlationId: event.correlationId,
      }),
      level: event.stream === 'security_telemetry' ? 'warn' : 'info',
    });
  }
}

export function storeLog(entry: LogEntry, sessionId: SessionId | null = null): void {
  if (!atLeast(entry.level, dbLevel)) return;
  logs.push({ ...entry, sessionId });
  if (entry.level === 'error') {
    sendDiscord('error', {
      title: `${entry.scope}: ${entry.message}`,
      description: entry.fields ? describe(entry.fields) : '',
      level: 'error',
    });
  }
}

function describe(fields: Record<string, unknown>): string {
  return Object.entries(fields)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `**${k}**: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join('\n');
}

let flushing = false;
let lastFailure: string | null = null;

async function flushOnce<T>(
  queue: BatchQueue<T>,
  write: (batch: T[]) => ReturnType<typeof insertLogs>,
): Promise<boolean> {
  const batch = queue.take(BATCH_SIZE);
  if (batch.length === 0) return true;
  const result = await write(batch);
  if (result.ok) return true;
  queue.restore(batch);
  if (lastFailure !== result.reason)
    console.error(`telemetry: could not store ${batch.length} entries (${result.reason})`);
  lastFailure = result.reason;
  return false;
}

export async function flush(): Promise<void> {
  if (flushing || kernel.state !== 'ready') return;
  flushing = true;
  try {
    const okEvents = await flushOnce(events, (b) => insertEvents(kernel.db, b));
    const okLogs = await flushOnce(logs, (b) => insertLogs(kernel.db, b));
    if (okEvents && okLogs) lastFailure = null;
  } finally {
    flushing = false;
  }
}

export const telemetryStatus = () => ({
  queuedEvents: events.size,
  queuedLogs: logs.size,
  droppedEvents: events.dropped,
  droppedLogs: logs.dropped,
  lastFailure,
  dbLevel,
});

setLogSink((entry) => storeLog(entry));
const timer = setInterval(() => void flush(), FLUSH_EVERY_MS);
kernel.teardown.track({ resource: SELF }, 'telemetry: timers', () => {
  clearInterval(timer);
  clearInterval(discordTimer);
  setLogSink(null);
});
