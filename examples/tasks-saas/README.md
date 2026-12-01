# Tasks SaaS Example

A complete, standalone B2B SaaS example built on Plat5:

- **Hierarchy & RBAC** (`plat5.yml`): `organization → project` with `admin`, `member`, `developer`, and `viewer` roles.
- **API** (`api/`): Go + Fiber tasks & user profile API with lifecycle purge webhook consumer and OpenTelemetry instrumentation.
- **Customer console** (`customer-console/`): SolidJS + TanStack Router app with sign-in, organizations, projects, members, bindings, invites, service accounts, API keys, audit log, tasks CRUD, and the interactive `/learn` probes.
- **Operator console** (`operator-console/`): SolidJS operator console on the operator gateway with cross-tenant tree browsing, member impersonation (`X-Plat5-As-Member`), tasks inspection tab, and operator audit log.

## Run

Copy this example into a new project:

```bash
plat5 init my-tasks-app --example tasks-saas
cd my-tasks-app
plat5 start
```

Or run directly from this directory:

```bash
plat5 start
```
