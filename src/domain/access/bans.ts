import type { Ban } from '@openv/contracts';

const utc = (ms: number) => `${new Date(ms).toISOString().replace('T', ' ').slice(0, 16)} UTC`;

/** What a banned player reads when refused. */
export function banMessage(ban: Pick<Ban, 'id' | 'reason' | 'expiresAt'>): string {
  const until = ban.expiresAt === null ? 'This ban is permanent.' : `This ban ends ${utc(ban.expiresAt)}.`;
  return `You are banned from this server.\nReason: ${ban.reason}\n${until}\nBan #${ban.id}: quote it when appealing.`;
}

/** `perm` / `permanent` → null (permanent); otherwise a duration in ms from `parse`; undefined if invalid. */
export function banDuration(
  text: string,
  parse: (t: string) => number | null | undefined,
): number | null | undefined {
  if (text === 'perm' || text === 'permanent') return null;
  const ms = parse(text);
  return typeof ms === 'number' && ms > 0 ? ms : undefined;
}
