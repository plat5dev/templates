# Plat5 Templates

Official application starter templates for the [Plat5 CLI](https://github.com/plat5dev/cli), indexed by [`plat5dev/registry`](https://github.com/plat5dev/registry).

Every template is a self-contained Plat5 plugin with a `plat5.plugin.yml` manifest at its root.

## Bare Service Starters (`type: service`, multi-instance via `--as <name>`)

Domain-free skeletons with health checks, OTLP environment hooks, and a clean `/[[.ServiceName]]` route — ideal for adding independent domain slices (`orders`, `billing`, `notifications`, …).

| Path | Stack | Notes |
|------|-------|-------|
| [`services/go-fiber-service`](services/go-fiber-service) | Go + Fiber | Bare service mounted at `/<name>`; supports `--as <name>` |
| [`services/bun-effect-service`](services/bun-effect-service) | Bun + Effect | Bare service mounted at `/<name>`; supports `--as <name>` |
| [`services/node-fastify-service`](services/node-fastify-service) | Node + Fastify | Bare service mounted at `/<name>`; supports `--as <name>` |

## Reference Domain APIs (`type: service`)

Complete demo APIs with SQLite persistence, lifecycle log consumers, and domain routes.

| Path | Stack | Notes |
|------|-------|-------|
| [`services/go-fiber-tasks-api`](services/go-fiber-tasks-api) | Go + Fiber + SQLite | Reference tasks & user profile API (pairs with `solid-customer-console`) |
| [`services/bun-effect-tasks-api`](services/bun-effect-tasks-api) | Bun + Effect + SQLite | Reference tasks & user profile API (pairs with `solid-customer-console`) |
| [`services/node-fastify-tasks-api`](services/node-fastify-tasks-api) | Node + Fastify + TypeBox + SQLite | Reference tasks & user profile API (pairs with `solid-customer-console`) |
| [`services/go-topaz-documents-api`](services/go-topaz-documents-api) | Go + Fiber + Topaz Directory v3 | Reference record-level ReBAC documents & sharing API (AuthZEN 1.0) |

## Consoles

| Path | Type | Stack |
|------|------|-------|
| [`consoles/solid-customer-console`](consoles/solid-customer-console) | `customer-console` | Vite + Solid 2 + TanStack (tasks & profile UI) |
| [`consoles/solid-operator-console`](consoles/solid-operator-console) | `operator-console` | Vite + Solid 2 + TanStack |

## Usage

```bash
plat5 init my-app --service go-fiber-tasks-api
plat5 add go-fiber-service --as orders
```

Or directly by monorepo subpath without a registry:

```bash
plat5 add plat5dev/templates//services/go-fiber-service --as orders
```
