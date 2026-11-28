# Customer console — agent contract

A customer-facing starter console for Plat5 APIs, built with Solid 2, TanStack Router, TanStack Query, `@ui-sdk/solid`, and Tailwind CSS v4.

## Locked

| Invariant | Location |
|---|---|
| Static SPA only. No SSR server, no secrets | `vite.config.ts`, `Dockerfile` |
| Runtime `/config.js` wins over `VITE_*` build env and local defaults | `src/config.ts`, `docker/config.sh` |
| Login is OAuth Authorization Code + PKCE (`sessionStorage` tokens) | `src/auth/session.ts` |
| Invite tokens never go to Auth `/authorize` or OAuth `state` | `src/auth/session.ts` |
| Console paths mirror the gateway's paths by slug | `src/router.tsx`, `src/api/tree.ts` |
| UI visibility is gated solely by `POST /access/routes`, never `membership.permissions` | `src/org/routeChecks.ts` |
| Errors show `error.message`; `403` never claims existence and shows `details.permissions` | `src/components/ErrorAlert.tsx` |
| `@ui-sdk/core` stays excluded from Vite `optimizeDeps` | `vite.config.ts` |

## Stop conditions

- Reading `membership.permissions` to hide, disable, or guard controls
- Calling backend services directly instead of through the Plat5 gateway
- Putting secrets or server-side code in this repo
- Using `window.confirm()` or `window.prompt()` instead of UI SDK dialogs

## UI SDK

Before using `@ui-sdk/solid`, follow the `ui-sdk` skill if it is installed, and read `node_modules/@ui-sdk/solid/docs/llms.txt`. To build a new component from behaviors, also search `node_modules/@ui-sdk/solid/docs/core.md` by heading, and read `rendering.md` next to it.

## Working here

1. Run `bun run lint && bun run build` before finishing.
2. Don't commit unless asked.
