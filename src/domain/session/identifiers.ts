import { PLAYER_IDENTIFIER_PATTERN } from '@openv/contracts';

const MAX_TOKEN_LENGTH = 128;

export interface PlayerIds {
  /** The `license:` identifier: one account per license. */
  license: string;
  /** Every usable identifier, the license included. IP addresses are dropped (shared, changing, personal). */
  identifiers: string[];
  /** Hardware tokens, which survive a new license on the same PC. */
  tokens: string[];
}

/**
 * Sorts FXServer's raw identifiers and tokens (pattern: Framework-V `fv-core/src/server/identity/services/accounts.ts`).
 * `null` when there is no `license:` identifier, which means the player cannot get an account.
 */
export function readPlayerIds(identifiers: readonly unknown[], tokens: readonly unknown[]): PlayerIds | null {
  const valid = identifiers.filter(
    (id): id is string =>
      typeof id === 'string' && !id.startsWith('ip:') && PLAYER_IDENTIFIER_PATTERN.test(id),
  );
  const license = valid.find((id) => id.startsWith('license:'));
  if (!license) return null;
  return {
    license,
    identifiers: [...new Set(valid)],
    tokens: [
      ...new Set(
        tokens.filter(
          (t): t is string => typeof t === 'string' && t.length > 0 && t.length <= MAX_TOKEN_LENGTH,
        ),
      ),
    ],
  };
}

/** Player names are display text only: trimmed, control characters removed, 1–64 characters. */
export function cleanPlayerName(name: unknown): string {
  const printable = [...String(name ?? '')].filter((c) => {
    const code = c.charCodeAt(0);
    return code >= 0x20 && code !== 0x7f;
  });
  const cleaned = printable.join('').trim().slice(0, 64);
  return cleaned || 'Unknown';
}
