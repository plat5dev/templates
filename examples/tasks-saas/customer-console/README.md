# Tasks SaaS — Customer Console

Example customer console built on [`solid-customer-console`](../../../consoles/solid-customer-console/README.md) and paired with `../api` (`organization → project`).

## Differences from `solid-customer-console`

- **Tasks & user profile:** Registers the `Tasks` domain page inside projects (`src/appPages.tsx`, `src/api/endpoints.ts`, `src/api/queries.ts`) and `/user/profile` support against `../api`.
- **Interactive `/learn` probes:** Adds the self-contained teaching page in `src/learn/` (remove `src/learn/`, `learnRoute` in `src/router.tsx`, and its sidebar link in `src/components/Layout.tsx` when adapting to your app).
- **Fixed hierarchy:** Pre-wired `src/api/tree.ts` and `src/router.tsx` for `../plat5.yml`'s `organization → project` tree.

## Run & deploy

See [`../../../consoles/solid-customer-console/README.md`](../../../consoles/solid-customer-console/README.md) for local `bun run dev` (`:3001`), runtime `/config.js` container env (`nginxinc/nginx-unprivileged`), quality checks, and the SPA vs. BFF production security note.

MIT — see [LICENSE](../../../LICENSE).
