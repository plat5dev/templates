# Topaz ReBAC Documents Example

A complete, standalone record-level authorization example combining Plat5 with [Topaz](https://www.topaz.sh/) (OpenID AuthZEN 1.0):

- **External ReBAC authorizer** (`plat5.yml`, `authorizer/`): Topaz Directory v3 evaluates both Plat5 hierarchy permissions (`organization_read`, `project_read`, …) and record-level document permissions (`docs_read`, `docs_write`, `docs_delete`). Directory writes require API key auth (`TOPAZ_API_KEY`).
- **Documents API** (`api/`): Go + Fiber service that manages documents and sharing relationships (with strict owner-only escalation/revocation guards and last-owner protection), wraps node creation routes to seed Topaz tuples, and cleans up relations on `node.purged` / `member.removed` / `user.deleted` lifecycle events.

## Quick start

Copy this example into a new project and initialize `.env.local`:

```bash
plat5 init my-docs-app --example topaz-documents
cd my-docs-app
cp .env.example .env.local
plat5 start
```

Or run directly from this directory:

```bash
cp .env.example .env.local
plat5 start
```

## Walkthrough (`curl`)

After `plat5 start` finishes, print the seeded dev user's API key (`plat5 status`) and exercise the full ReBAC flow through the gateway (`http://localhost:5400`):

```bash
KEY="plat5-uk-1-..."  # copy the personal key from `plat5 status`

# 1. Create an organization (api wraps POST /orgs and bootstraps organization#admin in Topaz)
curl -sf -X POST http://localhost:5400/orgs \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"display_name":"Acme Docs","slug":"acme-docs"}' | jq

# 2. Create a project under that organization (bootstraps project#organization + project#admin in Topaz)
curl -sf -X POST http://localhost:5400/orgs/acme-docs/projects \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"display_name":"Handbook","slug":"handbook"}' | jq

# 3. Create a document (creator automatically becomes document#owner)
DOC_ID=$(curl -sf -X POST http://localhost:5400/orgs/acme-docs/projects/handbook/documents \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"title":"Security Policy","body":"Zero-trust defaults."}' | jq -r '.id')

# 4. List documents (batch-filtered via Topaz AuthZEN /access/v1/evaluations)
curl -sf http://localhost:5400/orgs/acme-docs/projects/handbook/documents \
  -H "Authorization: Bearer $KEY" | jq

# 5. Inspect shares on the document (only owners may grant/revoke owner access)
curl -sf "http://localhost:5400/orgs/acme-docs/projects/handbook/documents/${DOC_ID}/shares" \
  -H "Authorization: Bearer $KEY" | jq

# 6. Read/update your own profile
curl -sf -X PUT http://localhost:5400/user/profile \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"bio":"ReBAC explorer"}' | jq
```

## Running API tests

```bash
cd api && go test -race -count=1 ./...
```
