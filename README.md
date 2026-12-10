# openv-core

The OpenV kernel: sessions, RPC, database adapter and migrations, the double-entry ledger and taxes, RBAC, spatial
registry, state-bag guard, telemetry and diagnostics.

> **Status:** Phase 1, in progress. Built: database adapter and migrations, sessions, RPC, telemetry, state-bag
> guard, ledger, RBAC, config records with tax rules, zones, and the console commands in
> [`docs/reference/commands.md`](https://github.com/OpenV-FiveM/openv/blob/main/docs/reference/commands.md).
> Not ready for servers yet.

This repository is one resource of [OpenV](https://github.com/OpenV-FiveM/openv). It builds inside the hub
workspace, which provides the shared contracts and the build tooling:

```sh
git clone --recurse-submodules https://github.com/OpenV-FiveM/openv
cd openv/framework
pnpm install
pnpm test && pnpm build openv-core
```

- Design: [Core Kernel Specification](https://github.com/OpenV-FiveM/openv/blob/main/docs/02-core-kernel-spec.md)
- Rules for contributors: [`AGENTS.md`](https://github.com/OpenV-FiveM/openv/blob/main/AGENTS.md)

Released versions attach a ready-to-run zip (`fxmanifest.lua`, `dist/`, `migrations/`) to each GitHub release.

MIT licensed.
