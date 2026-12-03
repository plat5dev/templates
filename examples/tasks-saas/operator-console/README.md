# Tasks SaaS — Operator Console

Example operator console built on [`solid-operator-console`](../../../consoles/solid-operator-console/README.md) and paired with `../api` (`organization → project`).

## Differences from `solid-operator-console`

- **Tasks inspection tab:** Registers the `Tasks` tab on `project` nodes via `APP_NODE_TABS` in `src/appTabs.tsx` (`src/api/tasks.ts`, `src/pages/TasksTab.tsx`). Replace `APP_NODE_TABS` and remove those two files when adapting to another API.
- **Fixed hierarchy:** Pre-configured `src/api/kinds.ts` for `../plat5.yml`'s `organization → project` tree.

## Run & deploy

See [`../../../consoles/solid-operator-console/README.md`](../../../consoles/solid-operator-console/README.md) for local `bun run dev` (`:5412`), runtime `/config.js` container env (`nginxinc/nginx-unprivileged`), Cloudflare Pages setup, quality checks, and the SPA vs. BFF production security note.

MIT — see [LICENSE](../../../LICENSE).
