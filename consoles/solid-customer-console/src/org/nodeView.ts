import { createContext, useContext, type Accessor } from "solid-js"
import type { KindName } from "../api/tree"
import type { Membership, Node } from "../api/types"

/** A node the pages below work in: its path, and what the caller holds there. */
export type NodeView = {
  kind: KindName
  slug: string
  /** The gateway path, which is also this app's: `/orgs/acme/projects/web`. */
  path: string
  /** Null when the node's route check doesn't allow reading it (e.g. a member with access only on a child project). */
  node: Node | null
  /** Who the caller is here: their member id and status (from Layer A `GET /{root}/membership`), plus roles and permissions when Plat5 manages roles (`GET …/membership/bindings`). */
  membership: Membership | null
  /** The node's name; when it can't be read, from the ancestors of a node you can; else its slug. */
  name: string
  reload: () => Promise<void>
}

/** The chain of nodes in view, root first. Reactive accessor so nested updates propagate. */
export const ScopeContext = createContext<Accessor<NodeView[]>>(() => [])

/**
 * Where each level reports its view once loaded, by depth (the org is 0), and null when
 * it unmounts: the scope bar and the last scope sit outside the routes, in the layout.
 */
export const ReportContext = createContext<(depth: number, view: NodeView | null) => void>(() => {})

/**
 * The answers to the scope bar's checks for the node in view (`scopeChecks` in
 * `layoutChecks.ts`), by name: `read:{i}`, `list:{i}` and the rest.
 */
export const ScopeAnswersContext = createContext<Accessor<Record<string, boolean>>>(() => ({}))

/** Every node in view, root first: the org, then the project. */
export function useNodeViews(): Accessor<NodeView[]> {
  return useContext(ScopeContext)
}

/** The node the page is about: the innermost in view. */
export function useNodeView(): Accessor<NodeView> {
  const views = useContext(ScopeContext)
  return () => {
    const list = views()
    return list[list.length - 1]!
  }
}

/** The root in view: the org. */
export function useRootView(): Accessor<NodeView> {
  const views = useContext(ScopeContext)
  return () => views()[0]!
}
