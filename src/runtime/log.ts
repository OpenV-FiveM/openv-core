import type { LogEntry, LogLevel } from '@openv/contracts';

/**
 * Console logger. FXServer already prefixes script output with the resource name, so lines read
 * `[script:openv-core] db: …`. Structured fields are appended as JSON; never pass secrets or raw identifiers.
 */
export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

const format = (scope: string, message: string, fields?: Record<string, unknown>) =>
  fields && Object.keys(fields).length > 0
    ? `${scope}: ${message} ${safeJson(fields)}`
    : `${scope}: ${message}`;

function safeJson(fields: Record<string, unknown>): string {
  try {
    return JSON.stringify(fields, (_key, value: unknown) => (value instanceof Error ? value.message : value));
  } catch {
    return '{…}';
  }
}

type Sink = (entry: LogEntry) => void;
let sink: Sink | null = null;

/** Receives every log line after it is printed (server: database and Discord; client: error reports). */
export function setLogSink(next: Sink | null): void {
  sink = next;
}

function writeLine(level: LogLevel, scope: string, message: string, fields?: Record<string, unknown>): void {
  const line = format(scope, message, fields);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
  if (!sink) return;
  try {
    sink({ level, scope, message, fields: fields ?? null, at: Date.now() });
  } catch {
    // A failing sink must never break logging or feed itself.
  }
}

export function createLogger(scope: string): Logger {
  return {
    info: (message, fields) => writeLine('info', scope, message, fields),
    warn: (message, fields) => writeLine('warn', scope, message, fields),
    error: (message, fields) => writeLine('error', scope, message, fields),
  };
}
