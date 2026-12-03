# Operator console (Solid + TanStack + UI SDK)

A general-purpose starter console for your operators, on the [operator gateway](https://github.com/plat5dev/operator): every tree of nodes and every person, their bindings, members, service accounts, keys, invites and audit logs, the operator log, and a raw request workbench for anything else.

It is a static SPA. It signs operators in with OIDC or OAuth 2.0 (authorization code + PKCE, public client), then calls the operator gateway's paths by node id with the operator token. It has no backend and no secrets. The gateway authenticates, authorizes, and records every request in the operator log.

`plat5 init` (or `plat5 add solid-operator-console`) copies it into a project's `operator-console/` folder and renders `src/api/kinds.ts` from your `plat5.yml`. Add your own domain tabs in `src/appTabs.tsx`.

Stack: **Vite 8 · Solid 2 · TanStack Router · TanStack Query · `@ui-sdk/solid` · Tailwind CSS v4 · TypeScript · `oauth4webapi`**

## Visual plane

It wears the operator plane's look: Plat5's paper and ink with an **amber** accent, a persistent amber bar across the top naming the gateway and signed-in operator, and an `operator` tag beside the wordmark. The customer console is violet and Plat5 itself is blue, so nobody mistakes the operator plane for the customer product.

## Run

`plat5 start` runs it at `http://localhost:5412` with the CLI's operator module (gateway `:5410`, operator IdP `:5411`, client `operator-console`). Sign in locally as `operator@example.com` / `password`.

On your own machine against a running stack (`plat5 start -x app`):

```bash
bun install
bun run dev          # http://127.0.0.1:5412
```

Local `bun run dev` defaults to the `plat5 start` operator stack (`http://localhost:5410`, `http://localhost:5411`, `operator-console`). To point at another gateway or IdP, copy `.env.example` to `.env.local` and edit it.

## Settings

`bun run build` requires the build-time `VITE_*` variables below (so a Cloudflare Pages deploy never ships pointing at localhost). `bun run build:runtime` skips the check for container images that inject `/config.js` at startup via `docker/config.sh`. Runtime `/config.js` always wins over build-time `VITE_*`.

| Container env (`docker/config.sh`) | Build-time (`VITE_*`) | Dev default | Notes |
|---|---|---|---|
| `GATEWAY_URL` | `VITE_GATEWAY_URL` | `http://localhost:5410` | Required in prod. Gateway origin; `CORS_ALLOWED_ORIGINS` must include console origin |
| `AUTH_ISSUER` | `VITE_AUTH_ISSUER` | `http://localhost:5411` | Required in prod. Must match gateway `AUTH_ISSUER` exactly |
| `AUTH_CLIENT_ID` | `VITE_AUTH_CLIENT_ID` | `operator-console` | Required in prod. Public PKCE client; redirect URI `<origin>/callback` |
| `AUTH_SCOPES` | `VITE_AUTH_SCOPES` | `openid profile email` | Optional |
| `AUTH_AUDIENCE` | `VITE_AUTH_AUDIENCE` | (unset) | Optional. Sent as `audience` on `/authorize` (e.g. Auth0) |

Plain `http` issuers are refused except on `localhost` and `127.0.0.1`.

## Structure

```
src/
  router.tsx         typed TanStack Router tree mirroring operator gateway paths
  appTabs.tsx        extension hook for your API's domain tabs on a node
  config.ts          runtime /config.js → VITE_* → dev defaults
  index.css          @layer ui-sdk, Tailwind v4, and amber operator design tokens
  api/               client.ts, kinds.ts, identity.ts, audit.ts, queries.ts, useMemberNames.ts
  auth/              OIDC/OAuth2 PKCE (oidc.ts), safeReturnTo, logout/revocation, sessionStorage token (session.ts), AuthContext
  components/ui/     styled wrappers around @ui-sdk/solid primitives (Dialog, Drawer, Select, Combobox, Menu, Tabs, SegmentedControl, Collapsible, Toast, AlertDialog)
  components/        Layout, ErrorAlert, NodeCrumbs, NodeTable, ActAs, KeysTable, AuditLog, auditValues, RoleSelect, RequireAuth, Wordmark
  pages/             HomePage, CallbackPage, NodesPage, NodePage, MemberPage, ServiceAccountPage, UsersPage, UserPage, OperatorLogPage, RequestPage
```

### Customizing for your product

- **Node kinds**: `src/api/kinds.ts` is rendered from `plat5.yml` on `init`/`add`; update it if you change `kinds:` later.
- **Add your API's tabs**: register tabs in `APP_NODE_TABS` in `src/appTabs.tsx`.
- **Add a standalone page**: add a page in `src/pages/`, register its route in `src/router.tsx`, and link it in `src/components/Layout.tsx`.

## Production image

The `Dockerfile` builds a static SPA behind non-root `nginxinc/nginx-unprivileged` (UID `101`) on `:8080`, writing runtime configuration to `/tmp/config.js` (served at `/config.js`):

```bash
docker build -t operator-console .
docker run -p 127.0.0.1:5412:8080 \
  -e GATEWAY_URL=http://localhost:5410 \
  -e AUTH_ISSUER=http://localhost:5411 \
  -e AUTH_CLIENT_ID=operator-console \
  operator-console
```

## Deploy to Cloudflare Pages

1. Connect the repository to Cloudflare Pages.
2. Build command: `bun run build`. Output directory: `dist`.
3. Set `VITE_GATEWAY_URL`, `VITE_AUTH_ISSUER`, `VITE_AUTH_CLIENT_ID` (plus optional `VITE_AUTH_SCOPES`, `VITE_AUTH_AUDIENCE`, and `BUN_VERSION`).
4. Register `<origin>/callback` on the IdP client and add `<origin>` to the gateway's `CORS_ALLOWED_ORIGINS`.

`public/_headers` sends `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`, and a strict `Content-Security-Policy` without `'unsafe-inline'` scripts.

## Production security note (SPA vs. BFF)

This starter console is a static SPA that authenticates operators with OIDC / OAuth 2.0 **Authorization Code + PKCE** and holds the active access token in browser storage (`sessionStorage`) for zero-backend simplicity. It ships with hardened defaults:

- Non-root `nginxinc/nginx-unprivileged` (UID `101`) with strict `Content-Security-Policy` (`script-src 'self'`, no `'unsafe-inline'` scripts; pre-paint theme runs from `/theme.js`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `X-Robots-Tag: noindex`.
- Same-origin `safeReturnTo` redirect guard.
- Best-effort RFC 7009 token revocation (`revocation_endpoint`) and OIDC RP-Initiated Logout (`end_session_endpoint`) on sign-out.

**Trade-off:** Because an operator console holds high-privilege credentials that can inspect or mutate across tenants, keeping bearer tokens in browser memory/storage carries an elevated XSS blast radius (any script running in the origin can exfiltrate the token). For higher-sensitivity production deployments of `solid-operator-console`, we **strongly recommend** placing a thin **Backend-for-Frontend (BFF)** (or zero-trust identity-aware proxy) in front of the SPA that completes OIDC login server-side, holds tokens server-side behind `HttpOnly; Secure; SameSite=Lax` (or `Strict`) cookies, and injects `Authorization: Bearer` headers on upstream operator gateway calls so browser JavaScript never touches raw operator tokens.

## Quality checks

```bash
bun run lint
bun test
bun run build:runtime
```

## License

MIT — see [LICENSE](../../LICENSE).
