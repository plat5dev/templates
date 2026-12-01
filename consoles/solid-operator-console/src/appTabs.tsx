import type { JSX } from "@solidjs/web"
import type { Node } from "./api/identity"

export type AppNodeTab = {
  /** Tab key (must not collide with built-in tabs: children, bindings, members, service-accounts, invites, roles, audit-events). */
  key: string
  /** Node kind this tab appears on (e.g. `"project"`). */
  kind: string
  label: string
  /** TanStack Router path template (e.g. `"/projects/$nodeId/items"`). */
  routePath: string
  /** Whether `?as=<memberId>` member impersonation is supported on this tab. */
  asMember?: boolean
  /** Build the console path for a given node. */
  nodePath: (node: Node) => string
  render: (props: { node: Node; memberId?: string }) => JSX.Element
}

/**
 * Your API's domain tabs on a node. Add entries here to expose your own service views
 * alongside the built-in Plat5 tabs (children, bindings, members, service accounts,
 * invites, roles, and audit log).
 *
 * Example:
 *
 *   {
 *     key: "orders",
 *     kind: "organization",
 *     label: "Orders",
 *     routePath: "/orgs/$nodeId/orders",
 *     asMember: true,
 *     nodePath: (node) => path`/orgs/${node.id}/orders`,
 *     render: ({ node, memberId }) => <OrdersTab node={node} memberId={memberId} />,
 *   }
 */
export const APP_NODE_TABS: AppNodeTab[] = []
