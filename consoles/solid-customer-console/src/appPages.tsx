import type { JSX } from "@solidjs/web"
import type { KindName } from "./api/tree"
import type { IconName } from "./components/icons"
import type { RouteCheck } from "./org/routeChecks"
import { TasksPage } from "./pages/TasksPage"

export type AppNodePage = {
  /** Which kind in `KINDS` (`src/api/tree.ts`) this page belongs to. */
  kind: KindName
  /** Path segment under the node (e.g. `"tasks"` -> `/orgs/{org}/projects/{project}/tasks`). */
  path: string
  label: string
  icon: IconName
  /** Main gateway call that gates the sidebar link via `POST /access/routes`. */
  check: (nodePath: string) => RouteCheck
  component: () => JSX.Element
}

/**
 * Your API's pages inside a node. Replace or remove the `tasks` entry when swapping
 * out the starter API for your own domain — `Layout.tsx` reads this list for the
 * Workspace sidebar section, and `router.tsx` wires its route.
 */
export const APP_NODE_PAGES: AppNodePage[] = [
  {
    kind: "project",
    path: "tasks",
    label: "Tasks",
    icon: "tasks",
    check: (at) => ({ method: "GET", path: `${at}/tasks` }),
    component: () => <TasksPage />,
  },
]
