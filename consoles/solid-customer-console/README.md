# Customer console (Solid + TanStack + UI SDK)

A general-purpose starter customer console for Plat5 API projects. It talks to Plat5 through the **gateway** and signs in with your IdP (browser OAuth/PKCE): account settings, personal API keys, hierarchy browsing, members, access bindings, invite links, service accounts and keys, and audit logs.

`plat5 init` (or `plat5 add solid-customer-console`) renders `src/api/tree.ts` from your `plat5.yml` hierarchy and authz mode, so the console adapts to any node tree out of the box. Fork it, rebrand it, and register your own domain pages in `src/appPages.tsx`.

Stack: **Vite 8 · Solid 2 · TanStack Router · TanStack Query · `@ui-sdk/solid` · Tailwind CSS v4 · TypeScript**

## Rebranding

- Edit the `--accent-*` CSS custom properties in `src/index.css` (light at `:root`, dark in the two blocks below).
- Swap `src/components/Wordmark.tsx` and `public/favicon.svg` for your own brand mark.
- Status indicators use shape rather than color, so nothing clashes with your accent.

## Run

Against a running local Plat5 stack (`plat5 start -x app`, or included via `docker-compose.yml`):

```bash
bun install
bun run dev          # http://127.0.0.1:3001
```

Defaults match `plat5 start` in Vite dev mode only: gateway `:5400`, Auth `:5401`, console `:3001` (beside the API on `:3000`). Sign in locally as `dev@example.com` / `password`.

Both Auth and the gateway must allow `http://localhost:3001`: locally `plat5 start` derives CORS and redirect origins from `app.web` (plus any extra `auth.origins`) in `plat5.local.yml`, or you can set `CORS_ALLOWED_ORIGINS` in `.env.local`; in production set `CORS_ALLOWED_ORIGINS` on the gateway and register `<origin>/callback` on your IdP.

## Structure

```
src/
  router.tsx         dynamic TanStack Router tree mirroring gateway paths from src/api/tree.ts
  appPages.tsx       extension hook for your API's domain pages inside a node
  index.css          @layer ui-sdk, Tailwind v4, and Plat5 design tokens
  api/               endpoints.ts, queries.ts (TanStack Query keys/options), tree.ts, client.ts
  auth/              PKCE sign-in, sessionStorage tokens, safeReturnTo, logout/revocation, invite stashing, AuthContext
  org/               NodeScope, batched POST /access/routes checks, lastScope, useMembers
  components/ui/     styled wrappers around @ui-sdk/solid primitives (Dialog, Select, Combobox, Menu, Tabs, Drawer, Toast, AlertDialog, …)
  components/        Layout (grouped sidebar + mobile Drawer), ScopeBar, ProfileMenu, ErrorAlert, …
  pages/             one file per route
```

### Customizing for your product

- **Add your domain pages**: register pages in `APP_NODE_PAGES` in `src/appPages.tsx` (automatically wired into the sidebar and router), and add your API calls in `src/api/endpoints.ts` + `src/api/queries.ts`.
- **Hierarchy changes**: `src/api/tree.ts` is rendered from `plat5.yml` on `init`/`add`; update `KINDS` and `CHAIN` if you edit `kinds:` later.

## Production image

The `Dockerfile` builds a static SPA served by non-root `nginxinc/nginx-unprivileged` (UID `101`) on `:8080` (`docker build -t my-console .`). Container environment variables are written to `/tmp/config.js` (served at `/config.js`) at startup (`docker/config.sh`), so one image serves any environment. Production builds refuse to boot with a clear configuration error screen if required settings are omitted (localhost defaults apply in `bun run dev` only):

| Container env | Build-time (`VITE_*`) | Dev default | Notes |
|---|---|---|---|
| `GATEWAY_URL` | `VITE_GATEWAY_URL` | `http://localhost:5400` | Required in prod |
| `AUTH_ISSUER` | `VITE_AUTH_ISSUER` | `http://localhost:5401` | Required in prod |
| `AUTH_CLIENT_ID` | `VITE_AUTH_CLIENT_ID` | `plat5` | Required in prod |
| `AUTH_REDIRECT_URI` | `VITE_AUTH_REDIRECT_URI` | `{window.location.origin}/callback` | Optional |
| `AUTH_AUDIENCE` | `VITE_AUTH_AUDIENCE` | (unset) | Optional |
| `AUTH_SCOPES` | `VITE_AUTH_SCOPES` | `openid profile email` | Optional |
| `AUTH_SUBJECT_CLAIM` | `VITE_AUTH_SUBJECT_CLAIM` | `sub` | Optional |

## Production security note (SPA vs. BFF)

This starter console is a static SPA that authenticates with OAuth 2.0 / OIDC **Authorization Code + PKCE** and holds access tokens in browser storage (`sessionStorage`) for zero-backend simplicity. It ships with hardened defaults:

- Non-root `nginxinc/nginx-unprivileged` (UID `101`) with strict `Content-Security-Policy` (`script-src 'self'`, no `'unsafe-inline'` scripts; pre-paint theme runs from `/theme.js`).
- Same-origin `safeReturnTo` redirect guard and explicit click-to-accept invite acceptance (with a 15-minute `SameSite=Lax` invite TTL).
- Best-effort RFC 7009 token revocation (`revocation_endpoint`) and OIDC RP-Initiated Logout (`end_session_endpoint`) on sign-out.

**Trade-off:** Because a pure SPA holds bearer tokens in browser memory/storage, any script executing in the console's origin (for example via an XSS vulnerability or a compromised front-end dependency) can read and exfiltrate the active token. For higher-sensitivity production deployments, place a thin **Backend-for-Frontend (BFF)** in front of the SPA that completes OAuth/OIDC server-side, stores tokens server-side behind `HttpOnly; Secure; SameSite=Lax` cookies, and injects `Authorization: Bearer` headers on upstream gateway calls so browser JavaScript never touches raw tokens.

## Quality checks

```bash
bun run lint
bun test
bun run build
```

## License

MIT — see [LICENSE](../../LICENSE).
