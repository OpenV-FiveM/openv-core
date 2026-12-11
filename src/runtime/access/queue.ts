import {
  KERNEL_CONFIG_NAMESPACES,
  KERNEL_PERMISSIONS,
  QUEUE_RULE_DEFAULTS,
  QUEUE_RULES_KEY,
  queueRulesSchema,
  type QueueRules,
} from '@openv/contracts';
import { ConnectQueue, queueMessage, type Waiting } from '../../domain/access/queue.ts';
import { registerNamespace } from '../config/config.ts';
import type { Deferrals } from '../events.ts';
import { kernel } from '../kernel.ts';
import { createLogger } from '../log.ts';
import { describeAccount } from '../rbac/rbac.ts';

// docs/reference/access.md#queue. Pattern: Framework-V `fv-core/src/server/identity/managers/{queue,priority}.ts`.

const log = createLogger('queue');
const MESSAGE_EVERY_TICKS = 5;
const JOINING_DELAY_MS = 500;

export const QueueText = {
  closedForRestart: 'The queue is closed for a server restart. Please reconnect in a few minutes.',
  closed: 'The queue is closed right now. Please try again later.',
  joining: 'Joining the server…',
  left: 'You left the queue.',
};

let rules: QueueRules = QUEUE_RULE_DEFAULTS;
let queue = new ConnectQueue({ savedPositionMs: 5 * 60_000, holdMs: 3 * 60_000 });

registerNamespace<QueueRules>({
  namespace: KERNEL_CONFIG_NAMESPACES.queue,
  schema: queueRulesSchema,
  schemaVersion: 1,
  permission: KERNEL_PERMISSIONS.accessRulesPublish.node,
  defaults: { [QUEUE_RULES_KEY]: QUEUE_RULE_DEFAULTS },
  validate: (key) => (key === QUEUE_RULES_KEY ? [] : [`the only key is "${QUEUE_RULES_KEY}"`]),
  apply(values) {
    rules = (values.get(QUEUE_RULES_KEY) as QueueRules | undefined) ?? QUEUE_RULE_DEFAULTS;
    // Applies to new tickets; nobody waits during boot, and later changes keep the current queue.
    if (queue.list().length === 0 && queue.heldCount() === 0)
      queue = new ConnectQueue({
        savedPositionMs: rules.savedPositionMinutes * 60_000,
        holdMs: rules.holdMinutes * 60_000,
      });
  },
});

interface Seat {
  name: string;
  deferrals: Deferrals;
  resolve: (admitted: boolean) => void;
}

const seats = new Map<number, Seat>();
/** Account id → crash priority expiry. */
const crashes = new Map<number, number>();
/** Account id → priority added by staff until the player next gets in. */
const temporary = new Map<number, number>();
let closedMessage: string | null = null;
let ticks = 0;

const cap = () => GetConvarInt('sv_maxclients', 32);
const players = () => GetNumPlayerIndices();
const connected = (key: number) => {
  const endpoint = GetPlayerEndpoint(String(key));
  return typeof endpoint === 'string' && endpoint.length > 0;
};

async function priorityOf(accountId: number): Promise<{ priority: number; reasons: string[] }> {
  const reasons: string[] = [];
  let total = 0;
  const add = (label: string, amount: number) => {
    if (amount <= 0) return;
    total += amount;
    reasons.push(`${label} +${amount}`);
  };
  if ((crashes.get(accountId) ?? 0) > kernel.now()) add('Reconnect priority', rules.crashPriority);
  add('Temporary priority', temporary.get(accountId) ?? 0);
  const account = await describeAccount(accountId);
  if (account.ok) for (const role of account.value.roles) add(`Role ${role}`, rules.rolePriority[role] ?? 0);
  return { priority: Math.min(rules.maxPriority, total), reasons };
}

function admit(key: number, accountId: number): void {
  const seat = seats.get(key);
  seats.delete(key);
  temporary.delete(accountId);
  if (!seat) return;
  seat.deferrals.update(QueueText.joining);
  setTimeout(() => seat.resolve(true), JOINING_DELAY_MS);
}

/**
 * Waits for a slot. Resolves true once admitted (the caller finishes the connection), false when the player left
 * or the queue closed (the queue already answered the deferrals).
 */
export async function waitInQueue(
  key: number,
  accountId: number,
  name: string,
  deferrals: Deferrals,
): Promise<boolean> {
  if (closedMessage !== null) {
    deferrals.done(closedMessage);
    return false;
  }
  const { priority, reasons } = await priorityOf(accountId);
  return new Promise<boolean>((resolve) => {
    seats.set(key, { name, deferrals, resolve });
    if (queue.add({ key, accountId, priority, reasons }, kernel.now(), cap(), players()))
      admit(key, accountId);
    else
      log.info(
        `${name} (account ${accountId}) queued at ${queue.list().findIndex((w) => w.key === key) + 1}/${queue.list().length}, priority ${priority}`,
      );
  });
}

/** `playerJoining`: the held slot is now a real player. */
export const queueJoined = (oldSource: number): void => void queue.joined(oldSource);

/** Any disconnect gives reconnect priority for a while. */
export function rememberDisconnect(accountId: number): void {
  if (rules.crashMinutes > 0 && rules.crashPriority > 0)
    crashes.set(accountId, kernel.now() + rules.crashMinutes * 60_000);
}

export function setTemporaryPriority(accountId: number, amount: number): void {
  if (amount > 0) temporary.set(accountId, amount);
  else temporary.delete(accountId);
}

function sendAway(list: Waiting[], message: string): void {
  for (const w of list) {
    const seat = seats.get(w.key);
    seats.delete(w.key);
    seat?.deferrals.done(message);
    seat?.resolve(false);
  }
}

/** Refuses new connections and sends everyone waiting away. Returns how many were waiting. */
export function closeQueue(message = QueueText.closed): number {
  closedMessage = message;
  const waiting = queue.clear();
  sendAway(waiting, message);
  log.info('queue closed', { waiting: waiting.length });
  return waiting.length;
}

export function openQueue(): void {
  closedMessage = null;
  log.info('queue opened');
}

export const queueState = () => ({
  closed: closedMessage !== null,
  cap: cap(),
  players: players(),
  held: queue.heldCount(),
  waiting: queue.list().map((w) => ({
    accountId: w.accountId,
    priority: w.priority,
    startedAt: w.startedAt,
    name: seats.get(w.key)?.name ?? '?',
  })),
});

export function maybeCloseForRestart(secondsRemaining: number): void {
  const minutes = rules.closeBeforeRestartMinutes;
  if (minutes > 0 && closedMessage === null && secondsRemaining <= minutes * 60)
    closeQueue(QueueText.closedForRestart);
}

setInterval(() => {
  const now = kernel.now();
  for (const [accountId, until] of crashes) if (until <= now) crashes.delete(accountId);
  const { admitted, left } = queue.tick(now, cap(), players(), connected);
  for (const w of left) {
    const seat = seats.get(w.key);
    seats.delete(w.key);
    seat?.resolve(false);
    log.info(`${seat?.name ?? '?'} (account ${w.accountId}) left the queue`);
  }
  for (const w of admitted) admit(w.key, w.accountId);
  ticks += 1;
  if (ticks % MESSAGE_EVERY_TICKS !== 0) return;
  const list = queue.list();
  list.forEach((w, i) => seats.get(w.key)?.deferrals.update(queueMessage(i + 1, list.length, w, now)));
}, 1000);
