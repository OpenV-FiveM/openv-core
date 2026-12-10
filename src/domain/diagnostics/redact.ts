// What a support bundle must never contain (docs/02-core-kernel-spec.md §9.2): connection strings, licence keys,
// webhooks, tokens, IP addresses and raw player identifiers.

const PATTERNS: [RegExp, string][] = [
  [/https?:\/\/(?:[a-z0-9-]+\.)*discord(?:app)?\.com\/api\/webhooks\/\S+/gi, '[webhook]'],
  [/mysql:\/\/\S+/gi, '[connection string]'],
  [/\b(?:user(?:name)?|password|pwd|host|server|database)=[^;\s"]+/gi, '[connection setting]'],
  [/\b(?:license2?|steam|discord|xbl|live|fivem|ip):[\w.:-]+/gi, '[identifier]'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[ip]'],
  [/\bcfxk_[\w-]+/gi, '[licence key]'],
  [/\b(?:Bot|Bearer)\s+[\w.-]{20,}/g, '[token]'],
];

const SECRET_KEYS = /(?:password|secret|token|webhook|licen[cs]e_?key|connection_?string)/i;

export function redactText(text: string): string {
  return PATTERNS.reduce((out, [pattern, label]) => out.replace(pattern, label), text);
}

/** Deep copy with every string redacted, and the values of secret-looking keys removed. */
export function redact(value: unknown): unknown {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEYS.test(k) ? '[redacted]' : redact(v)]),
    );
  }
  return value;
}
