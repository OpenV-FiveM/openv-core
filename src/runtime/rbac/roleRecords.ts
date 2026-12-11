import {
  ALL_PERMISSIONS,
  KERNEL_CONFIG_NAMESPACES,
  KERNEL_PERMISSIONS,
  ROLE_DEFAULTS,
  roleRecordSchema,
  type CorrelationId,
  type RoleRecord,
} from '@openv/contracts';
import { changedPatterns, roleProblems, toRoles } from '../../domain/rbac/roleRecords.ts';
import { namespaceSummary, publish, publishedValues, registerNamespace, setDraft } from '../config/config.ts';
import { loadRoles } from '../db/rbac.ts';
import { kernel } from '../kernel.ts';
import { createLogger } from '../log.ts';
import { consoleActor, holds, setRoles } from './rbac.ts';

// Roles are `rbac.roles` config records (docs/reference/permissions.md#roles): Draft → Publish, history, rollback.

const log = createLogger('rbac');
const NAMESPACE = KERNEL_CONFIG_NAMESPACES.roles;

registerNamespace<RoleRecord>({
  namespace: NAMESPACE,
  schema: roleRecordSchema,
  schemaVersion: 1,
  permission: KERNEL_PERMISSIONS.rbacRolesPublish.node,
  defaults: ROLE_DEFAULTS,
  async validate(key, value, published, actor) {
    const problems = roleProblems(key, value, published, ALL_PERMISSIONS);
    const before = publishedValues(NAMESPACE);
    if (!before.ok) return problems;
    for (const pattern of changedPatterns(key, before.value as Map<string, RoleRecord>, published)) {
      if (!(await holds(actor, pattern))) problems.push(`you do not hold ${pattern} yourself`);
    }
    return problems;
  },
  apply(values) {
    setRoles(toRoles(values));
  },
});

const sameAsSeed = (key: string, role: RoleRecord): boolean => {
  const seed = ROLE_DEFAULTS[key];
  if (!seed || seed.label !== role.label || seed.parent !== role.parent) return false;
  const ids = (r: RoleRecord) =>
    r.grants
      .map((g) => `${g.effect} ${g.pattern}`)
      .sort()
      .join('|');
  return ids(seed) === ids(role);
};

/**
 * Before roles were config records they lived in `ov_rbac_roles` / `ov_rbac_role_nodes`. While no role record has
 * been published, any role there that differs from the seeds is published once, as the console, parents first.
 */
export async function importLegacyRoles(): Promise<void> {
  if ((namespaceSummary().find((n) => n.namespace === NAMESPACE)?.published ?? 0) > 0) return;
  const legacy = await loadRoles(kernel.db);
  if (!legacy.ok) return log.warn('could not read the old role tables', { reason: legacy.reason });
  const pending = [...legacy.value.values()]
    .map((r) => ({
      key: r.name,
      value: { label: r.label, parent: r.parent, enabled: true, grants: r.grants },
    }))
    .filter((r) => !sameAsSeed(r.key, r.value));
  const done = new Set(Object.keys(ROLE_DEFAULTS));
  while (pending.length > 0) {
    const next = pending.findIndex((r) => r.value.parent === null || done.has(r.value.parent));
    const [role] = pending.splice(next === -1 ? 0 : next, 1);
    if (!role) break;
    const correlationId = kernel.newId() as CorrelationId;
    const drafted = await setDraft(consoleActor, NAMESPACE, role.key, role.value, correlationId, true);
    const published = drafted.ok
      ? await publish(consoleActor, NAMESPACE, role.key, 'Imported from the old role tables', correlationId)
      : drafted;
    if (published.ok) done.add(role.key);
    else
      log.warn('could not import role', {
        role: role.key,
        reason: published.reason,
        message: published.message,
      });
  }
}
