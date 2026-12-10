# Plat5 Templates & Examples

Official starter **templates** and standalone runnable **examples** for the [Plat5 CLI](https://github.com/plat5dev/cli), indexed by [`plat5dev/registry`](https://github.com/plat5dev/registry).

## Service Templates (`type: service`, multi-instance via `--as <name>`)

Domain-free skeletons with readiness checks and a `/<service>` route adapted to your `plat5.yml` root kind, ready for adding independent domain services (`orders`, `billing`, `notifications`, …).

| Path | Stack | Notes |
|------|-------|-------|
| [`services/go-fiber-service`](services/go-fiber-service) | Go + Fiber | Bare service mounted at `/<name>`; supports `--as <name>` |
| [`services/bun-effect-service`](services/bun-effect-service) | Bun + Effect | Bare service mounted at `/<name>`; supports `--as <name>` |
| [`services/node-fastify-service`](services/node-fastify-service) | Node + Fastify | Bare service mounted at `/<name>`; supports `--as <name>` |

## Console Templates (`customer-console`, `operator-console`)

Hierarchy-adaptive starter consoles rendered from your `plat5.yml` with extension hooks (`src/appPages.tsx`, `src/appTabs.tsx`) for your own domain views.

| Path | Type | Stack |
|------|------|-------|
| [`consoles/solid-customer-console`](consoles/solid-customer-console) | `customer-console` | Vite + Solid 2 + TanStack |
| [`consoles/solid-operator-console`](consoles/solid-operator-console) | `operator-console` | Vite + Solid 2 + TanStack |

## Standalone Examples (`examples/`)

Self-contained, runnable Plat5 projects you can copy with `plat5 init <dir> --example <id>` or run directly via `plat5 start`.

| Path | What it demonstrates |
|------|----------------------|
| [`examples/tasks-saas`](examples/tasks-saas) | Complete B2B SaaS app: `organization → project`, Go Fiber tasks & profile API, customer console with Tasks + `/learn` probes, and operator console with Tasks tab |
| [`examples/topaz-documents`](examples/topaz-documents) | Record-level ReBAC document sharing with Topaz Directory v3 (OpenID AuthZEN 1.0) |
| [`examples/user-first-topaz`](examples/user-first-topaz) | User-first starter with zero `tenancy:`, `scope: user` AuthZEN record-level sharing (Topaz), `credential_permissions`, `X-Plat5-Audit-Resource`, and `POST /internal/users/lookup` |
| [`examples/enterprise-sso`](examples/enterprise-sso) | 3-level `organization → project → environment` hierarchy, custom roles, SSO `policy_claims`, tiered rate limits, Keycloak SSO, GitHub Actions CI, and staging/prod overlays |

## Usage

```bash
# Start a new project with a bare service and starter console
plat5 init my-app --service go-fiber-service --customer-console solid-customer-console

# Add another domain service on Day 2
plat5 add go-fiber-service --as orders

# Copy a complete standalone example
plat5 init my-tasks-app --example tasks-saas
```
