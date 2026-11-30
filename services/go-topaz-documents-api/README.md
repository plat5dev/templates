# go-topaz-documents-api

A Go + Fiber service plugin for Plat5 using [Topaz](https://www.topaz.sh/) Directory v3 + OpenID AuthZEN 1.0 for record-level ReBAC authorization and document sharing.

## What this service demonstrates

1. **External AuthZEN 1.0 authorization (`--authorizer topaz`)**: Composes with the `topaz` authorizer plugin (`authorizer:` in `plat5.yml`), replacing built-in RBAC across every permission-gated route, node list filter (`list_permission`), and `POST /access/routes` check.
2. **Custom permission separator (`routes.permission_separator: "_"`)**: Topaz forbids `:` in permission identifiers, so the `topaz` authorizer plugin sets `routes.permission_separator: "_"` (persisted into `plat5.local.yml`), producing underscore-separated permissions (`organization_read`, `project_read`, `docs_read`, …) across `plat5.yml`, `topaz/manifest.yaml`, and `plat5 routes generate`.
3. **Wrapping identity routes for synchronous bootstrap**: `services/api.yml` claims `POST /orgs` and `POST /orgs/{organization}/projects`. The API forwards creation to `identity` on the internal network, synchronously writes the creator's `admin` relation (and the project's parent `organization` relation) to Topaz's directory, and returns `201` — so the creator's next request succeeds immediately with no async race. `plat5 routes generate` detects those claimed routes and skips them in `services/identity.yml` automatically.
4. **Record-level authorization & sharing**: `/documents/{doc_id}` and `/documents/{doc_id}/shares` declare `resource: { type: document, id: "{project.id}:{doc_id}" }` in `services/api.yml`. The gateway checks Topaz before forwarding; handlers do no auth checks and only write/delete Topaz relations on create, share, unshare, and delete.
5. **Lifecycle cleanup**: `lifecycle.go` follows `GET /internal/events` on `identity` and deletes SQLite rows and Topaz objects/relations on `node.purged`, `member.removed`, and `user.deleted`.

## Running with the Plat5 CLI

Scaffold a project pairing the `topaz` authorizer plugin with this service:

```bash
plat5 init my-app --authorizer topaz --service go-topaz-documents-api -y
cd my-app
plat5 start
```

`plat5 start` runs the Plat5 stack alongside `topaz` (from `docker-compose.infra.yml`) and `api` (from `docker-compose.yml`), connecting both containers to the Plat5 network automatically. On boot, `api` syncs `topaz/manifest.yaml` to Topaz.

## Running tests

```bash
go test ./...
```
