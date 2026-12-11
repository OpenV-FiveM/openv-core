import {
  CONFIG_KEY_PATTERN,
  CONFIG_MAX_PAYLOAD_CHARS,
  KERNEL_CONFIG_INFO,
  MODULE_CONFIG_NAMESPACES,
  type ConfigChange,
  type ConfigRecordState,
  type EditableNamespace,
  type ConfigFailure,
  type ConfigNamespaceInfo,
  type ConfigRecord,
  type CorrelationId,
  type Result,
} from '@openv/contracts';
import { err, ok } from '@openv/shared';
import { z } from 'zod/mini';
import { en } from 'zod/locales';
import { diffValues, mergeDefaults, overlayOf } from '../../domain/config/records.ts';
import {
  draftRecords,
  publishedRecords,
  publishRecords,
  recordHistory,
  saveDraft,
  discardDraft,
} from '../db/records.ts';
import { kernel } from '../kernel.ts';
import { createLogger } from '../log.ts';
import { check, principalOf, type Actor } from '../rbac/rbac.ts';
import { record } from '../telemetry/telemetry.ts';

// docs/03-control-plane-and-ui.md §B.2–B.3: Draft → Validate → Diff → Publish → Rollback.

const log = createLogger('config');

// Readable validation messages ("Too big: expected number to be <=10000") instead of zod/mini's "Invalid input".
z.config(en());

export interface ConfigNamespace<T> {
  namespace: string;
  schema: z.ZodMiniType<T>;
  schemaVersion: number;
  /** Node needed to draft, publish, discard and roll back records in this namespace. */
  permission: string;
  /** Plain names for the Control Plane; kernel namespaces use `KERNEL_CONFIG_INFO`. */
  info?: ConfigNamespaceInfo;
  /** Seed defaults in code, by key. A record stores only what differs from its key's default. */
  defaults?: Readonly<Record<string, T>>;
  /** Cross-record checks run before publishing (`actor` is who publishes); return problems, empty when fine. */
  validate?: (
    key: string,
    value: T,
    published: ReadonlyMap<string, T>,
    actor: Actor,
  ) => string[] | Promise<string[]>;
  /** Called with every published value (defaults included) after boot and after each publish. */
  apply: (values: ReadonlyMap<string, T>) => void;
}

interface Entry {
  def: ConfigNamespace<unknown>;
  published: Map<string, { version: number; value: unknown }>;
  invalid: number;
}

const namespaces = new Map<string, Entry>();

export function registerNamespace<T>(def: ConfigNamespace<T>): void {
  namespaces.set(def.namespace, { def: def as ConfigNamespace<unknown>, published: new Map(), invalid: 0 });
}

const problemsOf = (error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }) =>
  error.issues.map((i) => `${i.path.map(String).join('.') || '(value)'}: ${i.message}`);

function parse(entry: Entry, key: string, overlay: unknown): Result<unknown, ConfigFailure> {
  const merged = mergeDefaults(entry.def.defaults?.[key], overlay);
  const parsed = entry.def.schema.safeParse(merged);
  return parsed.success ? ok(parsed.data) : err('invalid_payload', problemsOf(parsed.error).join('; '));
}

function valuesOf(entry: Entry): Map<string, unknown> {
  const values = new Map<string, unknown>(Object.entries(entry.def.defaults ?? {}));
  for (const [key, p] of entry.published) values.set(key, p.value);
  return values;
}

function applyNamespace(entry: Entry): void {
  try {
    entry.def.apply(valuesOf(entry));
  } catch (error) {
    log.error('applying config failed', { namespace: entry.def.namespace, error });
  }
}

/** Reads every published record at boot. A record that no longer parses is skipped (its default applies) and counted. */
export async function loadConfig(): Promise<boolean> {
  const rows = await publishedRecords(kernel.db);
  if (!rows.ok) {
    log.error('could not load config records', { reason: rows.reason });
    return false;
  }
  for (const entry of namespaces.values()) {
    entry.published.clear();
    entry.invalid = 0;
  }
  for (const row of rows.value) {
    const entry = namespaces.get(row.namespace);
    if (entry) fill(entry, row);
  }
  for (const entry of namespaces.values()) applyNamespace(entry);
  return true;
}

function fill(
  entry: Entry,
  row: { namespace: string; key: string; version: number; schemaVersion: number; payload: unknown },
): void {
  const value = row.schemaVersion === entry.def.schemaVersion ? parse(entry, row.key, row.payload) : null;
  if (value?.ok) entry.published.set(row.key, { version: row.version, value: value.value });
  else {
    entry.invalid++;
    log.warn('skipped a published config record that does not match its schema', {
      namespace: row.namespace,
      key: row.key,
      version: row.version,
    });
  }
}

/**
 * A module registers a namespace declared in contracts (`MODULE_CONFIG_NAMESPACES`). Its published records load
 * now; `onChange` gets every value after that and after each publish. It is unregistered when the module stops.
 */
export async function registerModuleNamespace(
  resource: string,
  name: string,
  onChange: ((values: [string, unknown][]) => void) | null,
): Promise<Result<true, ConfigFailure | 'not_owner'>> {
  const def = MODULE_CONFIG_NAMESPACES.find((d) => d.namespace === name);
  if (!def) return err('unknown_namespace');
  if (def.owner !== resource) return err('not_owner');
  const entry: Entry = {
    def: {
      namespace: def.namespace,
      schema: def.schema,
      schemaVersion: def.schemaVersion,
      permission: def.permission.node,
      ...(def.defaults ? { defaults: def.defaults } : {}),
      ...(def.info ? { info: def.info } : {}),
      apply: (values) => onChange?.([...values]),
    },
    published: new Map(),
    invalid: 0,
  };
  const rows = await publishedRecords(kernel.db);
  if (!rows.ok) return err(rows.reason);
  for (const row of rows.value) if (row.namespace === name) fill(entry, row);
  namespaces.set(name, entry);
  applyNamespace(entry);
  kernel.teardown.track({ resource }, `config: ${name}`, () => {
    if (namespaces.get(name) === entry) namespaces.delete(name);
  });
  return ok(true);
}

export const namespaceSummary = () =>
  [...namespaces.values()].map((e) => ({
    namespace: e.def.namespace,
    permission: e.def.permission,
    published: e.published.size,
    defaults: Object.keys(e.def.defaults ?? {}).length,
    invalid: e.invalid,
  }));

/** Published values (defaults included) of a namespace. */
export function publishedValues(namespace: string): Result<Map<string, unknown>, ConfigFailure> {
  const entry = namespaces.get(namespace);
  return entry ? ok(valuesOf(entry)) : err('unknown_namespace');
}

async function access(actor: Actor, namespace: string, key: string): Promise<Result<Entry, ConfigFailure>> {
  const entry = namespaces.get(namespace);
  if (!entry) return err('unknown_namespace');
  if (!CONFIG_KEY_PATTERN.test(key)) return err('invalid_key');
  if (!(await check(actor, entry.def.permission)).allowed) return err('forbidden');
  return ok(entry);
}

async function currentDraft(
  namespace: string,
  key: string,
): Promise<Result<ConfigRecord | null, ConfigFailure>> {
  const drafts = await draftRecords(kernel.db, namespace);
  if (!drafts.ok) return err(drafts.reason);
  return ok(drafts.value.find((d) => d.key === key) ?? null);
}

/**
 * Edits the key's draft: the fields given replace those of the open draft (or else the published value, or else the
 * default). Arrays and scalars replace; objects merge. With `replace`, `patch` is the whole value (the Control Plane's
 * forms), so optional fields it leaves out are removed.
 */
export async function setDraft(
  actor: Actor,
  namespace: string,
  key: string,
  patch: unknown,
  correlationId: CorrelationId,
  replace = false,
): Promise<Result<{ version: number; changes: ConfigChange[] }, ConfigFailure>> {
  const allowed = await access(actor, namespace, key);
  if (!allowed.ok) return allowed;
  const entry = allowed.value;
  const draft = await currentDraft(namespace, key);
  if (!draft.ok) return draft;

  const defaults = entry.def.defaults?.[key];
  const base = draft.value
    ? mergeDefaults(defaults, draft.value.payload)
    : (entry.published.get(key)?.value ?? defaults);
  const next = replace ? mergeDefaults(defaults, patch) : mergeDefaults(base, patch);
  const parsed = entry.def.schema.safeParse(next);
  if (!parsed.success) return err('invalid_payload', problemsOf(parsed.error).join('; '));
  const overlay = overlayOf(defaults, parsed.data) ?? {};
  if (JSON.stringify(overlay).length > CONFIG_MAX_PAYLOAD_CHARS) return err('too_large');

  const saved = await saveDraft(kernel.db, {
    namespace,
    key,
    author: principalOf(actor),
    correlationId,
    now: kernel.now(),
    payload: overlay,
    schemaVersion: entry.def.schemaVersion,
  });
  if (!saved.ok) return err(saved.reason);
  const changes = diffValues(entry.published.get(key)?.value ?? defaults, parsed.data);
  record('config:drafted', {
    correlationId,
    actor: principalOf(actor),
    subject: `${namespace}:${key}`,
    data: { namespace, key, version: saved.value, changes: changes.length },
  });
  return ok({ version: saved.value, changes });
}

/** The open draft against what is published now. */
export async function diffDraft(
  namespace: string,
  key: string,
): Promise<Result<ConfigChange[], ConfigFailure>> {
  const entry = namespaces.get(namespace);
  if (!entry) return err('unknown_namespace');
  const draft = await currentDraft(namespace, key);
  if (!draft.ok) return draft;
  if (!draft.value) return err('no_draft');
  const value = mergeDefaults(entry.def.defaults?.[key], draft.value.payload);
  return ok(diffValues(entry.published.get(key)?.value ?? entry.def.defaults?.[key], value));
}

export async function history(
  namespace: string,
  key: string,
): Promise<Result<ConfigRecord[], ConfigFailure>> {
  if (!namespaces.has(namespace)) return err('unknown_namespace');
  const rows = await recordHistory(kernel.db, namespace, key);
  return rows.ok ? ok(rows.value) : err(rows.reason);
}

interface Prepared {
  entry: Entry;
  key: string;
  source: ConfigRecord;
  value: unknown;
  changes: ConfigChange[];
  rolledBackFrom?: number;
}

const refOf = (p: Prepared) => `${p.entry.def.namespace}:${p.key}`;

function prepare(
  entry: Entry,
  key: string,
  source: ConfigRecord,
  rolledBackFrom?: number,
): Result<Prepared, ConfigFailure> {
  if (source.schemaVersion !== entry.def.schemaVersion) {
    return err('invalid_payload', `written for schema version ${source.schemaVersion}`);
  }
  const value = parse(entry, key, source.payload);
  if (!value.ok) return value;
  const changes = diffValues(entry.published.get(key)?.value ?? entry.def.defaults?.[key], value.value);
  if (changes.length === 0 && entry.published.has(key)) return err('unchanged');
  return ok({
    entry,
    key,
    source,
    value: value.value,
    changes,
    ...(rolledBackFrom === undefined ? {} : { rolledBackFrom }),
  });
}

/** Cross-record checks, each record seeing the others of its set as already published. */
async function setProblems(actor: Actor, set: Prepared[]): Promise<string[]> {
  const problems: string[] = [];
  for (const p of set) {
    if (!p.entry.def.validate) continue;
    const others = valuesOf(p.entry);
    for (const q of set) if (q.entry === p.entry) others.set(q.key, q.value);
    const found = await p.entry.def.validate(p.key, p.value, others, actor);
    problems.push(...(set.length > 1 ? found.map((f) => `${refOf(p)}: ${f}`) : found));
  }
  return problems;
}

async function commit(
  actor: Actor,
  set: Prepared[],
  reason: string,
  correlationId: CorrelationId,
): Promise<
  Result<{ namespace: string; key: string; version: number; changes: ConfigChange[] }[], ConfigFailure>
> {
  const problems = await setProblems(actor, set);
  if (problems.length > 0) return err('rejected', problems.join('; '));

  const now = kernel.now();
  const saved = await publishRecords(
    kernel.db,
    set.map((p) => ({
      namespace: p.entry.def.namespace,
      key: p.key,
      author: principalOf(actor),
      correlationId,
      now,
      reason,
      expectPayload: JSON.stringify(p.source.payload),
      ...(p.rolledBackFrom === undefined ? {} : { fromVersion: p.rolledBackFrom }),
    })),
  );
  if (!saved.ok) return err(saved.reason);

  const out: { namespace: string; key: string; version: number; changes: ConfigChange[] }[] = [];
  for (const [i, p] of set.entries()) {
    const outcome = saved.value[i];
    if (!outcome || 'missing' in outcome) return err('conflict');
    const namespace = p.entry.def.namespace;
    const version = outcome.published.version;
    p.entry.published.set(p.key, { version, value: p.value });
    out.push({ namespace, key: p.key, version, changes: p.changes });
    record('config:published', {
      correlationId,
      actor: principalOf(actor),
      subject: refOf(p),
      data: {
        namespace,
        key: p.key,
        version,
        reason,
        changes: p.changes,
        ...(p.rolledBackFrom === undefined ? {} : { rolledBackFrom: p.rolledBackFrom }),
        ...(set.length > 1 ? { set: set.map(refOf) } : {}),
      },
    });
  }
  for (const entry of new Set(set.map((p) => p.entry))) applyNamespace(entry);
  return ok(out);
}

async function publishFrom(
  actor: Actor,
  entry: Entry,
  key: string,
  source: ConfigRecord,
  reason: string,
  correlationId: CorrelationId,
  rolledBackFrom?: number,
): Promise<Result<{ version: number; changes: ConfigChange[] }, ConfigFailure>> {
  const prepared = prepare(entry, key, source, rolledBackFrom);
  if (!prepared.ok) return prepared;
  const done = await commit(actor, [prepared.value], reason, correlationId);
  if (!done.ok) return done;
  const [one] = done.value;
  return ok({ version: one!.version, changes: one!.changes });
}

/** A change set (docs/03 §B.3): several open drafts published together in one transaction, or none of them. */
export async function publishSet(
  actor: Actor,
  records: { namespace: string; key: string }[],
  reason: string,
  correlationId: CorrelationId,
): Promise<
  Result<{ namespace: string; key: string; version: number; changes: ConfigChange[] }[], ConfigFailure>
> {
  if (!reason.trim()) return err('reason_required');
  const refs = new Set(records.map((r) => `${r.namespace}:${r.key}`));
  if (records.length === 0 || refs.size !== records.length) return err('invalid_key', 'each entry once');
  const set: Prepared[] = [];
  for (const r of records) {
    const allowed = await access(actor, r.namespace, r.key);
    if (!allowed.ok) return allowed;
    const draft = await currentDraft(r.namespace, r.key);
    if (!draft.ok) return draft;
    if (!draft.value) return err('no_draft', `${r.namespace}:${r.key}`);
    const prepared = prepare(allowed.value, r.key, draft.value);
    if (!prepared.ok)
      return err(
        prepared.reason,
        `${r.namespace}:${r.key}${prepared.message ? `: ${prepared.message}` : ''}`,
      );
    set.push(prepared.value);
  }
  return commit(actor, set, reason, correlationId);
}

export async function publish(
  actor: Actor,
  namespace: string,
  key: string,
  reason: string,
  correlationId: CorrelationId,
): Promise<Result<{ version: number; changes: ConfigChange[] }, ConfigFailure>> {
  if (!reason.trim()) return err('reason_required');
  const allowed = await access(actor, namespace, key);
  if (!allowed.ok) return allowed;
  const draft = await currentDraft(namespace, key);
  if (!draft.ok) return draft;
  if (!draft.value) return err('no_draft');
  return publishFrom(actor, allowed.value, key, draft.value, reason, correlationId);
}

/** Publishes a new version whose payload equals `version`'s. History is never rewritten. */
export async function rollback(
  actor: Actor,
  namespace: string,
  key: string,
  version: number,
  reason: string,
  correlationId: CorrelationId,
): Promise<Result<{ version: number; changes: ConfigChange[] }, ConfigFailure>> {
  if (!reason.trim()) return err('reason_required');
  const allowed = await access(actor, namespace, key);
  if (!allowed.ok) return allowed;
  const rows = await recordHistory(kernel.db, namespace, key);
  if (!rows.ok) return err(rows.reason);
  const source = rows.value.find(
    (r) => r.version === version && r.status !== 'draft' && r.status !== 'discarded',
  );
  if (!source) return err('not_found');
  return publishFrom(actor, allowed.value, key, source, reason, correlationId, version);
}

export async function discard(
  actor: Actor,
  namespace: string,
  key: string,
  correlationId: CorrelationId,
): Promise<Result<true, ConfigFailure>> {
  const allowed = await access(actor, namespace, key);
  if (!allowed.ok) return allowed;
  const done = await discardDraft(kernel.db, namespace, key);
  if (!done.ok) return err(done.reason);
  if (done.value === 0) return err('no_draft');
  record('config:discarded', {
    correlationId,
    actor: principalOf(actor),
    subject: `${namespace}:${key}`,
    data: { namespace, key },
  });
  return ok(true);
}

function jsonSchemaOf(entry: Entry): unknown {
  try {
    return z.toJSONSchema(entry.def.schema, { unrepresentable: 'any' });
  } catch {
    return null;
  }
}

/** The namespaces this actor may edit (holds the node of), with every key that has a default, a record or a draft. */
export async function editableNamespaces(actor: Actor): Promise<Result<EditableNamespace[], ConfigFailure>> {
  const out: EditableNamespace[] = [];
  for (const entry of namespaces.values()) {
    if (!(await check(actor, entry.def.permission)).allowed) continue;
    const drafts = await draftRecords(kernel.db, entry.def.namespace);
    if (!drafts.ok) return err(drafts.reason);
    const keys = new Set([
      ...Object.keys(entry.def.defaults ?? {}),
      ...entry.published.keys(),
      ...drafts.value.map((d) => d.key),
    ]);
    out.push({
      namespace: entry.def.namespace,
      info: entry.def.info ?? KERNEL_CONFIG_INFO[entry.def.namespace] ?? null,
      jsonSchema: jsonSchemaOf(entry),
      keys: [...keys].sort().map((key) => ({
        key,
        publishedVersion: entry.published.get(key)?.version ?? null,
        hasDefault: entry.def.defaults?.[key] !== undefined,
        draftVersion: drafts.value.find((d) => d.key === key)?.version ?? null,
      })),
    });
  }
  return ok(out.sort((a, b) => a.namespace.localeCompare(b.namespace)));
}

/** What is live for a key (published, else the default) and its open draft, merged with the default. */
export async function recordState(
  actor: Actor,
  namespace: string,
  key: string,
): Promise<Result<ConfigRecordState, ConfigFailure>> {
  const allowed = await access(actor, namespace, key);
  if (!allowed.ok) return allowed;
  const entry = allowed.value;
  const draft = await currentDraft(namespace, key);
  if (!draft.ok) return draft;
  const defaults = entry.def.defaults?.[key];
  return ok({
    live: entry.published.get(key)?.value ?? defaults ?? null,
    publishedVersion: entry.published.get(key)?.version ?? null,
    draft: draft.value ? mergeDefaults(defaults, draft.value.payload) : null,
    draftVersion: draft.value?.version ?? null,
  });
}

/** `diffDraft` and `history` for a player: only in namespaces they may edit. */
export async function guardedRead<T>(
  actor: Actor,
  namespace: string,
  key: string,
  read: () => Promise<Result<T, ConfigFailure>>,
): Promise<Result<T, ConfigFailure>> {
  const allowed = await access(actor, namespace, key);
  return allowed.ok ? read() : allowed;
}
