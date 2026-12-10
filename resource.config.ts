import { defineResource } from '@openv/tooling';

export default defineResource({
  description:
    'OpenV kernel: sessions, RPC, database, ledger and taxes, RBAC, spatial, state guard, telemetry',
  version: '0.1.0',
  dependencies: ['oxmysql'],
});
