# User-First Plat5 + Topaz Example

A runnable **user-first** Plat5 starter with **no multi-tenant `tenancy:` block**. It demonstrates:

- **Zero `tenancy:`** in [`plat5.yml`](plat5.yml) — only OIDC/JWT auth, personal API keys, rate limits, upstream Ed25519 signing, audit logging, and an OpenID AuthZEN 1.0 authorizer (Topaz).
- **`scope: user` record-level authorization** in [`services/api.yml`](services/api.yml) — item and share routes declare `permissions` + `resource: { type: todo, id: "{todo_id}" }`, enforced at the gateway with `subject: { type: "user", id: "<user_id>" }` and uniform `403`s.
- **Explicit credential narrowing** — collection routes (`GET /api/todos`, `POST /api/todos`) use `credential_permissions` so narrowed personal API keys work cleanly without pretending a PDP check ran.
- **First-class audit `resource` tagging** — item routes auto-capture `resource: "todo:<todo_id>"`; `POST /api/todos` emits `X-Plat5-Audit-Resource: todo:<id>`. Filter with `GET /user/audit-events?resource=todo:<id>`.
- **Zero shadow PII** — live owner/collaborator display names are fetched via Identity's internal `POST /internal/users/lookup`, and `user.deleted` lifecycle events clean up owned todos and Topaz tuples automatically.

## Run locally

```bash
plat5 init my-todos --example user-first-topaz
cd my-todos
plat5 start
```

## Try it

1. Sign in as two dev users (Alice and Bob) via Plat5 Auth (`http://localhost:5400`) to get bearer tokens `$ALICE_TOKEN` and `$BOB_TOKEN`, and grab Bob's `user_id` from `GET /user`.
2. Create a todo as Alice:
   ```bash
   TODO_ID=$(curl -sf -X POST http://localhost:5400/api/todos \
     -H "Authorization: Bearer $ALICE_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"title":"Ship user-first AuthZEN"}' | jq -r .id)
   ```
3. Verify Bob gets a uniform `403` before sharing:
   ```bash
   curl -i http://localhost:5400/api/todos/$TODO_ID -H "Authorization: Bearer $BOB_TOKEN"
   ```
4. Share the todo with Bob (`editor` or `viewer`):
   ```bash
   curl -sf -X POST http://localhost:5400/api/todos/$TODO_ID/shares \
     -H "Authorization: Bearer $ALICE_TOKEN" \
     -H "Content-Type: application/json" \
     -d "{\"user_id\":\"$BOB_USER_ID\",\"relation\":\"editor\"}"
   ```
5. Bob can now read and edit `/api/todos/$TODO_ID`, check button visibility via `POST /access/routes`, and Alice can inspect her resource-tagged audit trail via `GET /user/audit-events?resource=todo:$TODO_ID`.
