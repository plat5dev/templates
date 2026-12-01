import type { JSX } from "@solidjs/web"
import type { KindName } from "./api/tree"
import type { IconName } from "./components/icons"
import type { RouteCheck } from "./org/routeChecks"

export type AppNodePage = {
  /** Which node kind this page lives inside (e.g. `"project"` or `"organization"`). */
  kind: KindName
  /** Path segment under the node (e.g. `"orders"` -> `/orgs/{org}/orders`). */
  path: string
  label: string
  icon: IconName
  /** The gateway call that decides whether the caller can see this nav item. */
  check: (nodePath: string) => RouteCheck
  component: () => JSX.Element
}

/**
 * Your API's domain pages inside a node. Add entries here to expose your own
 * product views in the sidebar and router alongside Plat5's built-in identity
 * and audit pages.
 *
 * Example:
 *
 *   {
 *     kind: "project",
 *     path: "orders",
 *     label: "Orders",
 *     icon: "tasks",
 *     check: (at) => ({ method: "GET", path: `${at}/orders` }),
 *     component: () => <OrdersPage />,
 *   }
 */
export const APP_NODE_PAGES: AppNodePage[] = []
