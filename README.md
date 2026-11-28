# Plat5 Templates

Official application starter templates for the [Plat5 CLI](https://github.com/plat5dev/cli), indexed by [`plat5dev/registry`](https://github.com/plat5dev/registry).

Every template is a self-contained Plat5 plugin with a `plat5.plugin.yml` manifest at its root.

## Services (`type: service`)

| Path | Stack | Notes |
|------|-------|-------|
| [`services/go-fiber-api`](services/go-fiber-api) | Go + Fiber + SQLite | Reference tasks & user profile API; supports `--as <name>` |
| [`services/bun-effect-api`](services/bun-effect-api) | Bun + Effect + SQLite | Reference tasks & user profile API; supports `--as <name>` |
| [`services/node-fastify-api`](services/node-fastify-api) | Node + Fastify + TypeBox + SQLite | Reference tasks & user profile API; supports `--as <name>` |
| [`services/go-topaz-api`](services/go-topaz-api) | Go + Fiber + Topaz AuthZEN 1.0 | Reference record-level ReBAC documents & sharing API |

## Consoles

| Path | Type | Stack |
|------|------|-------|
| [`consoles/solid-customer-console`](consoles/solid-customer-console) | `customer-console` | Vite + Solid 2 + TanStack |
| [`consoles/solid-operator-console`](consoles/solid-operator-console) | `operator-console` | Vite + Solid 2 + TanStack |

## Usage

```bash
plat5 init my-app --service go-fiber-api
plat5 add go-fiber-api --as orders
```

Or directly by monorepo subpath without a registry:

```bash
plat5 add plat5dev/templates//services/go-fiber-api --as orders
```
