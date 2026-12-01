# Customer console (Solid + TanStack + UI SDK)

A starter customer console for Plat5 API projects. It talks to Plat5 through the **gateway** and signs in with **Plat5 Auth** (browser OAuth/PKCE): profile, personal API keys, organizations and projects, members, access bindings, invite links, service accounts and keys, audit logs, and tasks.

This console pairs with the example tasks API in `../api` (tasks inside a project and `/user/profile`), and can be adapted to any Plat5 API (such as `examples/topaz-documents`). Fork it, rebrand it, and replace the starter domain pages with your own — or start from the general-purpose `solid-customer-console` template.

Stack: **Vite 8 · Solid 2 · TanStack Router · TanStack Query · `@ui-sdk/solid` · Tailwind CSS v4 · TypeScript**

## Rebranding

- Edit the `--accent-*` CSS custom properties in `src/index.css` (light at `:root`, dark in the two blocks below).
- Swap `src/components/Wordmark.tsx` and `public/favicon.svg` for your own brand mark.
- Status indicators use shape rather than color, so nothing clashes with your accent.

## Run

Against a running local Plat5 stack (`plat5 start -x app`, or included via `docker-compose.yml`):

```bash
bun install
bun run dev          # http://localhost:3001
```

Defaults match `plat5 start`: gateway `:5400`, Auth `:5401`, console `:3001` (beside the API on `:3000`). Sign in locally as `dev@example.com` / `password`.

Both Auth and the gateway must allow `http://localhost:3001`: locally `plat5 start` wires `app.web` (and `gateway.cors_allowed_origins`) in `plat5.local.yml` to both; in production set `CORS_ALLOWED_ORIGINS` on the gateway.

## Structure

```
src/
  router.tsx         explicit typed TanStack Router tree mirroring gateway paths
  appPages.tsx       your API's domain pages inside a node (Tasks by default)
  index.css          @layer ui-sdk, Tailwind v4, and Plat5 design tokens
  api/               endpoints.ts, queries.ts (TanStack Query keys/options), tree.ts, client.ts
  auth/              PKCE sign-in, sessionStorage tokens, invite stashing, AuthContext
  org/               NodeScope, batched POST /access/routes checks, lastScope, useMembers
  components/ui/     styled wrappers around @ui-sdk/solid primitives (Dialog, Select, Combobox, Menu, Tabs, Drawer, Toast, AlertDialog, …)
  components/        Layout (grouped sidebar + mobile Drawer), ScopeBar, ProfileMenu, ErrorAlert, …
  pages/             one file per route
  learn/             self-contained "How it works" page and probes
```

### Customizing for your product

- **Replace Tasks with your domain pages**: edit `APP_NODE_PAGES` in `src/appPages.tsx`, update the route under `projectRoute` in `src/router.tsx`, and add your API calls in `src/api/endpoints.ts` + `src/api/queries.ts`.
- **Drop the teaching page**: delete `src/learn/`, its `learnRoute` in `src/router.tsx`, and its sidebar link in `src/components/Layout.tsx`.

## Production image

The `Dockerfile` builds a static SPA served by nginx on `:8080` (`docker build -t my-console .`). Container environment variables are written to `/config.js` at startup (`docker/config.sh`), so one image serves any environment:

| Container env | Build-time (`bun run dev`) | Default |
|---|---|---|
| `GATEWAY_URL` | `VITE_GATEWAY_URL` | `http://localhost:5400` |
| `AUTH_ISSUER` | `VITE_AUTH_ISSUER` | `http://localhost:5401` |
| `AUTH_CLIENT_ID` | `VITE_AUTH_CLIENT_ID` | `plat5` |
| `AUTH_REDIRECT_URI` | `VITE_AUTH_REDIRECT_URI` | `{window.location.origin}/callback` |
| `AUTH_AUDIENCE` | `VITE_AUTH_AUDIENCE` | (unset) |
| `AUTH_SCOPES` | `VITE_AUTH_SCOPES` | `openid profile email` |
| `AUTH_SUBJECT_CLAIM` | `VITE_AUTH_SUBJECT_CLAIM` | `sub` |

## Quality checks

```bash
bun run lint
bun run build
```

## License

MIT — see [LICENSE](../../../LICENSE).
