import { runDoctor } from '../doctor/services/doctor.ts';
import {
  resourcePrincipal,
  TELEMETRY_EVENTS,
  ULID_PATTERN,
  CONTROL_PLANE_RESOURCE,
  CONTROL_PLANE_PERMISSIONS,
  KERNEL_PERMISSIONS,
  CONFIG_SET_MAX,
  LEDGER_ACCOUNT_KIND_LABELS,
  UI_EVENTS,
  type LedgerTransactionId,
  type ConfigFailure,
  type RbacFailure,
  type ActivityEvent,
  type CorrelationId,
  type HandlerContext,
  type HandlerOutcome,
  type KernelServerExports,
  type Result,
  type RpcContext,
  type SessionId,
} from '@openv/contracts';
import { err, formatMinorUnits, minorUnits, ok } from '@openv/shared';
import {
  diffDraft,
  discard,
  editableNamespaces,
  guardedRead,
  history,
  publish,
  publishSet,
  publishedValues,
  recordState,
  registerModuleNamespace,
  rollback,
  setDraft,
} from '../../runtime/config/config.ts';
import { sdkHello } from './instances.ts';
import { kernel } from '../../runtime/kernel.ts';
import { createLogger } from '../../runtime/log.ts';
import { listAccounts, openAccount, reverse, systemAccount, transfer } from '../../runtime/ledger/ledger.ts';
import { accountById, exploreAccounts, statementOf } from '../../runtime/db/ledger.ts';
import {
  check,
  describeAccount,
  grant,
  revoke,
  roleList,
  setRole,
  principalOf,
  type Actor,
} from '../../runtime/rbac/rbac.ts';
import { findEvent, findRpc, knownMessage } from '../../domain/rpc/catalog.ts';
import {
  callClient,
  completeTimedAction,
  emitClient,
  registerEvent,
  registerRpc,
  startTimedAction,
} from '../../runtime/rpc/server.ts';
import { addHook, collectHook, removeHook, runHook } from '../../runtime/hooks/hooks.ts';
import {
  bucketOf,
  createBucket,
  findNamedBucket,
  moveEntity,
  movePlayer,
  namedBucket,
  releaseBucket,
} from '../../runtime/routing/routing.ts';
import { isPlayerInZone, zonesAt, zonesOfPlayer } from '../../runtime/spatial/spatial.ts';
import { setState } from '../../runtime/state/guard.ts';
import { flush, record } from '../../runtime/telemetry/telemetry.ts';
import { accountEvents, searchEvents, type StoredEvent } from '../../runtime/db/telemetry.ts';
import { accountsOfKind } from '../../runtime/db/ledger.ts';
import { playing, playingOf, sourceOfStateId } from '../../runtime/characters/play.ts';
import { findByStateId, listCharacters } from '../../runtime/db/characters.ts';
import {
  moduleInsert,
  moduleMigrate,
  moduleQuery,
  moduleScalar,
  moduleSingle,
  moduleTransaction,
  moduleUpdate,
} from '../../runtime/db/modules.ts';

/** A kernel export with the calling resource added in front (docs/reference/sdk.md). */
type WithResource<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (resource: string, ...args: A) => R : never;
};

const plain = (ctx: RpcContext): HandlerContext => ({
  source: ctx.source,
  sessionId: ctx.sessionId,
  accountId: ctx.accountId,
  characterId: ctx.characterId,
  principal: ctx.principal,
  correlationId: ctx.correlationId,
  name: ctx.name,
});

const failed = (resource: string, name: string) =>
  new Error(`handler in ${resource} failed for ${name} (see that resource's log)`);

const correlation = (given: CorrelationId | undefined): CorrelationId =>
  given && ULID_PATTERN.test(given) ? given : (kernel.newId() as CorrelationId);

const ACTIVITY_PAGE = 50;
const MONEY_PAGE = 50;

/** openv-control-plane asking for a player who holds `node`. */
async function panelMay(resource: string, source: number, node: string): Promise<boolean> {
  const actor = operator(resource, source);
  return actor.ok && (await check(actor.value, node)).allowed;
}

/** A notification to whoever owns a ledger account, if they are online (`account:<id>` or the character in play). */
function tellOwner(owner: string, message: string): void {
  const [kind, id] = owner.split(':');
  for (const s of kernel.sessions.list()) {
    const theirs =
      (kind === 'account' && String(s.account.id) === id) ||
      (kind === 'character' && s.characterId !== null && String(s.characterId) === id);
    if (theirs) emitClient(UI_EVENTS.notify, s.sessionId, { type: 'info', title: 'Money', message });
  }
}

/** Up to a page of events for staff screens (details cut to 2 000 characters), and whether more exist. */
function eventPage(stored: StoredEvent[]): { events: ActivityEvent[]; more: boolean } {
  return {
    events: stored.slice(0, ACTIVITY_PAGE).map((e) => ({
      id: e.id,
      stream: e.stream as ActivityEvent['stream'],
      name: e.name,
      correlationId: e.correlationId,
      actor: e.actor,
      subject: e.subject,
      data: e.data && e.data.length > 2000 ? `${e.data.slice(0, 2000)}…` : e.data,
      at: e.createdAt,
    })),
    more: stored.length > ACTIVITY_PAGE,
  };
}
const MODULE_BLOCKED = /^(mint|sink)\.|^reversal$/;

/** Config editing for a player: only openv-control-plane may ask, and the player's own permissions apply. */
function operator(resource: string, source: number): Result<Actor, ConfigFailure> {
  if (resource !== CONTROL_PLANE_RESOURCE)
    return err('forbidden', 'only openv-control-plane edits config for players');
  const session = kernel.sessions.bySourceId(Number(source));
  return session ? ok({ console: false, accountId: session.account.id }) : err('forbidden', 'no session');
}

/** Roles for a player: openv-control-plane only, and the player must hold the Roles section's node. */
async function rbacReader(resource: string, source: number): Promise<Result<Actor, RbacFailure>> {
  const actor = operator(resource, source);
  if (!actor.ok) return err('forbidden');
  const decision = await check(actor.value, CONTROL_PLANE_PERMISSIONS.rolesRead.node);
  return decision.allowed ? ok(actor.value) : err('forbidden');
}

/** A server id (while online) or `account:<id>`, as the console's `role` / `perm` commands take. */
function accountOf(target: string): number | null {
  const account = /^account:(\d{1,18})$/.exec(target);
  if (account) return Number(account[1]);
  if (!/^\d{1,10}$/.test(target)) return null;
  return kernel.sessions.bySourceId(Number(target))?.account.id ?? null;
}

const onlineName = (accountId: number): string | null =>
  kernel.sessions.list().find((s) => s.account.id === accountId)?.account.name ?? null;

export const serverApi: WithResource<KernelServerExports> = {
  rpcRegister(resource, name, handler) {
    const def = findRpc(name);
    if (!def) return err(knownMessage(name) ? 'wrong_kind' : 'unknown_name');
    registerRpc(
      def,
      async (input, ctx) => {
        const outcome: HandlerOutcome = await handler(input, plain(ctx));
        if (!outcome.ok) throw failed(resource, name);
        return outcome.value as never;
      },
      resource,
    );
    return ok(true);
  },

  rpcOn(resource, name, handler) {
    const def = findEvent(name);
    if (!def) return err(knownMessage(name) ? 'wrong_kind' : 'unknown_name');
    registerEvent(
      def,
      async (payload, ctx) => {
        const outcome = await handler(payload, plain(ctx));
        if (!outcome.ok) throw failed(resource, name);
      },
      resource,
    );
    return ok(true);
  },

  async rpcCall(_resource, name, source, input) {
    const def = findRpc(name);
    if (!def) return { ok: false, error: 'no_handler' };
    const session = kernel.sessions.bySourceId(source);
    if (!session) return { ok: false, error: 'no_session' };
    if (!def.input.safeParse(input).success) return { ok: false, error: 'invalid_input' };
    return callClient(def, session.sessionId, input as never);
  },

  rpcEmit(_resource, name, source, payload) {
    const def = findEvent(name);
    if (!def) return err(knownMessage(name) ? 'wrong_kind' : 'unknown_name');
    const session = kernel.sessions.bySourceId(source);
    if (!session) return err('no_session');
    if (!def.payload.safeParse(payload).success)
      return err('unknown_name', 'payload does not match the contract');
    emitClient(def, session.sessionId, payload as never);
    return ok(true);
  },

  rpcStartTimedAction: (_resource, sessionId, key, durationMs) =>
    startTimedAction(sessionId as SessionId, key, durationMs),
  rpcCompleteTimedAction: (_resource, sessionId, key) => completeTimedAction(sessionId as SessionId, key),

  diagnosticsDoctor: () => runDoctor(),
  sessionsList: () =>
    kernel.sessions.list().map((s) => ({
      source: s.source,
      sessionId: s.sessionId,
      accountId: s.account.id,
      name: s.account.name,
      state: s.state,
      startedAt: s.startedAt,
      characterId: s.characterId,
      correlationId: s.correlationId,
    })),

  async configEditable(resource, source) {
    const actor = operator(resource, source);
    return actor.ok ? editableNamespaces(actor.value) : actor;
  },
  async configState(resource, source, namespace, key) {
    const actor = operator(resource, source);
    return actor.ok ? recordState(actor.value, String(namespace), String(key)) : actor;
  },
  async configDraft(resource, source, namespace, key, patch, correlationId) {
    const actor = operator(resource, source);
    return actor.ok
      ? setDraft(actor.value, String(namespace), String(key), patch, correlationId as CorrelationId, true)
      : actor;
  },
  async configDiff(resource, source, namespace, key) {
    const actor = operator(resource, source);
    if (!actor.ok) return actor;
    return guardedRead(actor.value, String(namespace), String(key), () =>
      diffDraft(String(namespace), String(key)),
    );
  },
  async configHistory(resource, source, namespace, key) {
    const actor = operator(resource, source);
    if (!actor.ok) return actor;
    return guardedRead(actor.value, String(namespace), String(key), () =>
      history(String(namespace), String(key)),
    );
  },
  async configPublish(resource, source, namespace, key, reason, correlationId) {
    const actor = operator(resource, source);
    return actor.ok
      ? publish(actor.value, String(namespace), String(key), String(reason), correlationId as CorrelationId)
      : actor;
  },
  async configPublishSet(resource, source, records, reason, correlationId) {
    const actor = operator(resource, source);
    if (!actor.ok) return actor;
    if (!Array.isArray(records) || records.length > CONFIG_SET_MAX)
      return err('invalid_key', 'too many entries');
    return publishSet(
      actor.value,
      records.map((r) => ({ namespace: String(r?.namespace), key: String(r?.key) })),
      String(reason),
      correlationId as CorrelationId,
    );
  },
  async configRollback(resource, source, namespace, key, version, reason, correlationId) {
    const actor = operator(resource, source);
    return actor.ok
      ? rollback(
          actor.value,
          String(namespace),
          String(key),
          Number(version),
          String(reason),
          correlationId as CorrelationId,
        )
      : actor;
  },
  async configDiscard(resource, source, namespace, key, correlationId) {
    const actor = operator(resource, source);
    return actor.ok
      ? discard(actor.value, String(namespace), String(key), correlationId as CorrelationId)
      : actor;
  },

  async telemetryOfAccount(resource, source, query) {
    const actor = operator(resource, source);
    if (!actor.ok) return err('forbidden');
    if (!(await check(actor.value, CONTROL_PLANE_PERMISSIONS.activityRead.node)).allowed)
      return err('forbidden');
    const accountId = Number(query.accountId);
    if (!Number.isSafeInteger(accountId) || accountId <= 0) return ok({ events: [], more: false });
    const characters = await listCharacters(kernel.db, accountId, true);
    if (!characters.ok) return characters;
    await flush();
    const events = await accountEvents(kernel.db, {
      principals: [`account:${accountId}`, ...characters.value.map((c) => `character:${c.id}`)],
      accountId,
      before: query.before === null ? null : Number(query.before),
      stream: query.stream,
      limit: ACTIVITY_PAGE + 1,
    });
    return events.ok ? ok(eventPage(events.value)) : events;
  },
  async telemetrySearch(resource, source, query) {
    const actor = operator(resource, source);
    if (!actor.ok) return err('forbidden');
    if (!(await check(actor.value, CONTROL_PLANE_PERMISSIONS.logsRead.node)).allowed) return err('forbidden');
    await flush();
    const events = await searchEvents(kernel.db, {
      stream: query.stream,
      name: query.name,
      correlationId: query.correlationId,
      who: query.who,
      before: query.before === null ? null : Number(query.before),
      after: query.after === null ? null : Number(query.after),
      limit: ACTIVITY_PAGE + 1,
    });
    return events.ok ? ok(eventPage(events.value)) : events;
  },
  async rbacRoles(resource, source) {
    const actor = await rbacReader(resource, source);
    if (!actor.ok) return actor;
    return ok(
      roleList().map((r) => ({ name: r.name, label: r.label, parent: r.parent, grants: [...r.grants] })),
    );
  },
  async rbacAccount(resource, source, target) {
    const actor = await rbacReader(resource, source);
    if (!actor.ok) return actor;
    const accountId = accountOf(String(target));
    if (accountId === null) return err('unknown_account');
    const access = await describeAccount(accountId);
    if (!access.ok) return access;
    return ok({
      accountId,
      name: onlineName(accountId),
      roles: access.value.roles,
      overrides: access.value.overrides.map((o) => ({
        pattern: o.pattern,
        effect: o.effect,
        expiresAt: o.expiresAt,
        grantedBy: o.grantedBy,
        reason: o.reason,
      })),
    });
  },
  async rbacExplain(resource, source, accountId, node) {
    const actor = await rbacReader(resource, source);
    if (!actor.ok) return actor;
    return ok(await check({ console: false, accountId: Number(accountId) }, String(node)));
  },
  async rbacSetRole(resource, source, accountId, role, member, correlationId) {
    const actor = await rbacReader(resource, source);
    if (!actor.ok) return actor;
    return setRole(actor.value, Number(accountId), String(role), member === true, correlation(correlationId));
  },
  async rbacGrant(resource, source, request, correlationId) {
    const actor = await rbacReader(resource, source);
    if (!actor.ok) return actor;
    return grant({
      actor: actor.value,
      accountId: Number(request.accountId),
      pattern: String(request.pattern),
      effect: request.effect === 'deny' ? 'deny' : 'allow',
      durationMs: request.durationMs === null ? null : Number(request.durationMs),
      reason: String(request.reason),
      correlationId: correlation(correlationId),
    });
  },
  async rbacRevoke(resource, source, accountId, pattern, reason, correlationId) {
    const actor = await rbacReader(resource, source);
    if (!actor.ok) return actor;
    return revoke(
      actor.value,
      Number(accountId),
      String(pattern),
      String(reason),
      correlation(correlationId),
    );
  },

  async permHas(_resource, source, node) {
    const session = kernel.sessions.bySourceId(source);
    if (!session) return false;
    return (await check({ console: false, accountId: session.account.id }, node)).allowed;
  },

  async ledgerTransfer(resource, request) {
    if (MODULE_BLOCKED.test(request.category)) return err('forbidden_category');
    const [mint, sink] = await Promise.all([systemAccount('system_mint'), systemAccount('system_sink')]);
    const system = new Set([mint, sink].filter((id) => id !== null));
    if (system.has(request.from) || system.has(request.to)) return err('forbidden_category');
    return transfer({
      from: request.from,
      to: request.to,
      gross: request.gross,
      category: request.category,
      memo: request.memo,
      actor: resourcePrincipal(resource),
      idempotencyKey: request.idempotencyKey?.slice(0, 64) || kernel.newId(),
      correlationId: correlation(request.correlationId),
    });
  },

  ledgerReverse: (resource, request) =>
    reverse({
      transactionId: request.transactionId,
      memo: request.memo,
      actor: resourcePrincipal(resource),
      idempotencyKey: request.idempotencyKey?.slice(0, 64) || kernel.newId(),
      correlationId: correlation(request.correlationId),
    }),

  ledgerOpenAccount: (resource, owner, kind) =>
    openAccount(owner, kind, resourcePrincipal(resource), kernel.newId() as CorrelationId),

  ledgerAccounts: (_resource, owner) => listAccounts(owner),
  async ledgerExplore(resource, source, query) {
    if (!(await panelMay(resource, source, CONTROL_PLANE_PERMISSIONS.moneyRead.node)))
      return err('forbidden');
    const accounts = await exploreAccounts(kernel.db, {
      search: query.search,
      before: query.before === null ? null : Number(query.before),
      limit: MONEY_PAGE + 1,
    });
    if (!accounts.ok) return accounts;
    return ok({ accounts: accounts.value.slice(0, MONEY_PAGE), more: accounts.value.length > MONEY_PAGE });
  },
  async ledgerStatement(resource, source, query) {
    if (!(await panelMay(resource, source, CONTROL_PLANE_PERMISSIONS.moneyRead.node)))
      return err('forbidden');
    const account = await accountById(kernel.db, Number(query.accountId));
    if (!account.ok) return account;
    if (!account.value) return err('not_found');
    const lines = await statementOf(kernel.db, {
      accountId: account.value.id,
      before: query.before === null ? null : Number(query.before),
      limit: MONEY_PAGE + 1,
    });
    if (!lines.ok) return lines;
    return ok({
      account: account.value,
      lines: lines.value.slice(0, MONEY_PAGE),
      more: lines.value.length > MONEY_PAGE,
    });
  },
  async ledgerAdjust(resource, source, request) {
    const actor = operator(resource, source);
    if (!actor.ok) return err('forbidden');
    if (!(await check(actor.value, CONTROL_PLANE_PERMISSIONS.moneyAdjust.node)).allowed)
      return err('forbidden');
    const account = await accountById(kernel.db, Number(request.accountId));
    if (!account.ok) return account;
    if (!account.value) return err('not_found');
    const amount = Number(request.amount);
    const change =
      request.adjustment === 'set'
        ? amount - account.value.balance
        : request.adjustment === 'add'
          ? amount
          : -amount;
    if (change === 0) return err('unchanged');
    const system = await systemAccount(change > 0 ? 'system_mint' : 'system_sink');
    if (system === null) return err('db_unavailable', 'a system account is missing (run doctor)');
    const receipt = await transfer({
      from: change > 0 ? system : account.value.id,
      to: change > 0 ? account.value.id : system,
      gross: minorUnits(Math.abs(change)),
      category: change > 0 ? 'mint.admin' : 'sink.admin',
      actor: principalOf(actor.value),
      memo: request.reason,
      idempotencyKey: kernel.newId(),
      correlationId: kernel.newId() as CorrelationId,
    });
    if (!receipt.ok) return receipt;
    const balance = receipt.value.entries.find((e) => e.account === account.value!.id)?.balanceAfter ?? 0;
    tellOwner(
      account.value.owner,
      `Staff ${change > 0 ? 'added' : 'removed'} ${formatMinorUnits(minorUnits(Math.abs(change)))} ${change > 0 ? 'to' : 'from'} your ${LEDGER_ACCOUNT_KIND_LABELS[account.value.kind].toLowerCase()}. It now holds ${formatMinorUnits(minorUnits(balance))}.`,
    );
    return ok({ transactionId: receipt.value.transactionId, balance });
  },
  async ledgerUndo(resource, source, request) {
    const actor = operator(resource, source);
    if (!actor.ok) return err('forbidden');
    if (!(await check(actor.value, CONTROL_PLANE_PERMISSIONS.moneyUndo.node)).allowed)
      return err('forbidden');
    const receipt = await reverse({
      transactionId: Number(request.transactionId) as LedgerTransactionId,
      actor: principalOf(actor.value),
      memo: request.reason,
      idempotencyKey: kernel.newId(),
      correlationId: kernel.newId() as CorrelationId,
    });
    if (!receipt.ok) return receipt;
    return ok({
      transactionId: receipt.value.transactionId,
      balance: receipt.value.entries[0]?.balanceAfter ?? 0,
    });
  },
  async ledgerTreasuries(resource, source) {
    const actor = operator(resource, source);
    if (!actor.ok) return err('forbidden');
    if (!(await check(actor.value, KERNEL_PERMISSIONS.ledgerTaxesPublish.node)).allowed)
      return err('forbidden');
    const accounts = await accountsOfKind(kernel.db, 'treasury');
    return accounts.ok ? ok(accounts.value.map((a) => ({ id: a.id, owner: a.owner }))) : accounts;
  },

  configPublished(_resource, namespace) {
    const values = publishedValues(namespace);
    return values.ok ? ok([...values.value]) : values;
  },

  sdkHello: (resource, instance) => sdkHello(resource, instance),
  configRegister: (resource, namespace, onChange) => registerModuleNamespace(resource, namespace, onChange),

  zonesOfPlayer: (_resource, source) => zonesOfPlayer(source),
  zonesContain: (_resource, source, id) => isPlayerInZone(source, id),
  zonesAt: (_resource, point, bucket) => zonesAt(point, bucket),

  hookAdd: (resource, name, handler, priority) => addHook(resource, name, handler, priority),
  hookRemove: (resource, id) => removeHook(resource, id),
  hookRun: (resource, name, args) => runHook(resource, name, Array.isArray(args) ? args : []),
  hookCollect: (resource, name, args) => collectHook(resource, name, Array.isArray(args) ? args : []),

  routingCreate: (resource, options) => createBucket(resource, options ?? {}),
  routingNamed: (resource, name, options) => namedBucket(resource, String(name).slice(0, 64), options ?? {}),
  routingFind: (_resource, name) => findNamedBucket(name),
  routingBucketOf: (_resource, source) => bucketOf(source),
  routingMovePlayer: (resource, source, bucket, correlationId) =>
    movePlayer(
      resourcePrincipal(resource),
      source,
      bucket,
      correlation((correlationId ?? undefined) as CorrelationId | undefined),
    ),
  routingMoveEntity: (_resource, entity, bucket) => moveEntity(entity, bucket),
  routingRelease: (resource, bucket) => releaseBucket(resource, bucket),

  stateSet: (resource, target, key, value) => setState(resource, target, key, value),

  telemetryRecord(resource, name, input) {
    if (!(name in TELEMETRY_EVENTS)) return err('unknown_name');
    record(name, {
      correlationId: correlation(input.correlationId),
      actor: resourcePrincipal(resource),
      subject: input.subject ?? null,
      sessionId: input.sessionId ?? null,
      data: input.data ?? null,
    });
    return ok(true);
  },

  logWrite(resource, level, scope, message, fields) {
    const log = createLogger(`${resource}:${scope}`.slice(0, 64));
    (level === 'debug' ? log.info : log[level])(message, fields ?? undefined);
  },

  charactersGet: (_resource, source) => playingOf(source),
  charactersSourceOf: (_resource, stateId) => sourceOfStateId(stateId),
  charactersOnline: () => playing(),
  async charactersFind(_resource, stateId) {
    if (!Number.isSafeInteger(stateId) || stateId <= 0) return ok(null);
    const found = await findByStateId(kernel.db, stateId);
    if (!found.ok) return found;
    if (!found.value) return ok(null);
    const { deletedAt: _deleted, ...character } = found.value;
    return ok(character);
  },
  async charactersOfAccount(_resource, accountId) {
    if (!Number.isSafeInteger(accountId) || accountId <= 0) return ok([]);
    const list = await listCharacters(kernel.db, accountId, true);
    if (!list.ok) return list;
    return ok(
      list.value.map((c) => ({
        id: c.id,
        stateId: c.stateId,
        firstName: c.firstName,
        lastName: c.lastName,
        dob: c.dob,
        gender: c.gender,
        lastPlayedAt: c.lastPlayedAt,
        deletedAt: c.deletedAt,
      })),
    );
  },
  dbMigrate: (resource) => moduleMigrate(resource),
  dbQuery: (resource, sql, params, correlationId) => moduleQuery(resource, sql, params, correlationId),
  dbSingle: (resource, sql, params, correlationId) => moduleSingle(resource, sql, params, correlationId),
  dbScalar: (resource, sql, params, correlationId) => moduleScalar(resource, sql, params, correlationId),
  dbInsert: (resource, sql, params, correlationId) => moduleInsert(resource, sql, params, correlationId),
  dbUpdate: (resource, sql, params, correlationId) => moduleUpdate(resource, sql, params, correlationId),
  dbTransaction: (resource, statements, correlationId) =>
    moduleTransaction(resource, statements, correlationId),
};
