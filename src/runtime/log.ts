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

export function createLogger(scope: string): Logger {
  return {
    info: (message, fields) => console.log(format(scope, message, fields)),
    warn: (message, fields) => console.warn(format(scope, message, fields)),
    error: (message, fields) => console.error(format(scope, message, fields)),
  };
}
