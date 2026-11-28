# template-go-topaz-api

A Go + Fiber starter API for Plat5 using [Topaz](https://www.topaz.sh/) as an external OpenID AuthZEN 1.0 ReBAC authorizer.

## What this starter demonstrates

1. **External AuthZEN 1.0 authorization (`authorizer:` in `plat5.yml`)**: Topaz replaces built-in RBAC across every permission-gated route, node list filter (`list_permission`), and `POST /access/routes` check.
2. **Custom permission separator (`routes.permission_separator: "_"`)**: Topaz forbids `:` in permission identifiers, so `plat5.template.yml` sets `routes.permission_separator: "_"` (persisted into `plat5.local.yml`), producing underscore-separated permissions (`organization_read`, `project_read`, `docs_read`, …) across `plat5.yml`, `topaz/manifest.yaml`, and `plat5 routes generate`.
3. **Wrapping identity routes for synchronous bootstrap**: `services/api.yml` claims `POST /orgs` and `POST /orgs/{organization}/projects`. The API forwards creation to `identity` on the internal network, synchronously writes the creator's `admin` relation (and the project's parent `organization` relation) to Topaz's directory, and returns `201` — so the creator's next request succeeds immediately with no async race. `plat5 routes generate` detects those claimed routes and skips them in `services/identity.yml` automatically.
4. **Record-level authorization & sharing**: `/documents/{doc_id}` and `/documents/{doc_id}/shares` declare `resource: { type: document, id: "{project.id}:{doc_id}" }` in `services/api.yml`. The gateway checks Topaz before forwarding; handlers do no auth checks and only write/delete Topaz relations on create, share, unshare, and delete.
5. **Lifecycle cleanup**: `lifecycle.go` follows `GET /internal/events` on `identity` and deletes SQLite rows and Topaz objects/relations on `node.purged`, `member.removed`, and `user.deleted`.

## Running with the Plat5 CLI

Scaffold a full project (API + consoles):

```bash
plat5 init my-app --template go-topaz-api -y
cd my-app
plat5 start
```

Or run this starter standalone from a checkout (uses `plat5.local.yml`):

```bash
plat5 start
```

`plat5 start` starts the Plat5 stack alongside both `topaz` and `api` from `docker-compose.yml` and connects both containers to the Plat5 network automatically (the CLI reads `authorizer.url` and every service `url` in `plat5.yml`). On boot, `api` syncs `topaz/manifest.yaml` to Topaz.

## Running tests

```bash
go test ./...
```
