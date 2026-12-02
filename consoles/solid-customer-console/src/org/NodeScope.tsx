import { Link, Outlet } from "@tanstack/solid-router"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { createEffect, createMemo, Match, Show, Switch, useContext } from "solid-js"
import { queries, queryKeys } from "../api/queries"
import { getKind, MANAGES_ROLES, ROOT_KIND, ROOT_PATH, type KindName } from "../api/tree"
import type { Node } from "../api/types"
import { ErrorAlert } from "../components/ErrorAlert"
import { LoadingState } from "../components/ui/Badge"
import { ReportContext, ScopeAnswersContext, ScopeContext, type NodeView } from "./nodeView"
import { useRouteChecks } from "./routeChecks"

/**
 * A route level for one kind: reads the node's slug from the route params, loads the
 * caller's membership there, and loads the node once its route check (`read:{depth}`)
 * allows reading it; renders child routes with it, and reports it to the layout.
 */
export function NodeScope(props: { kind: KindName; slug: string }) {
  const parents = useContext(ScopeContext)
  const answers = useContext(ScopeAnswersContext)
  const report = useContext(ReportContext)
  const queryClient = useQueryClient()

  const depth = createMemo(() => parents().length)
  const path = createMemo(() => {
    const list = parents()
    const base = list[list.length - 1]?.path ?? ""
    return `${base}/${getKind(props.kind).collection}/${props.slug}`
  })

  const readable = createMemo(() => answers()[`read:${depth()}`])
  const mine = createMemo(() => answers()["list:0"])

  const isRootLevel = createMemo(() => depth() === 0)
  const rootMembershipQuery = useQuery(() => ({
    ...queries.rootMembership(path()),
    enabled: isRootLevel() && !MANAGES_ROLES,
  }))
  const bindingsQuery = useQuery(() => ({
    ...queries.membershipBindings(path()),
    enabled: MANAGES_ROLES,
  }))
  const nodeQuery = useQuery(() => ({
    ...queries.node(path()),
    enabled: readable() === true,
  }))
  const myNodesQuery = useQuery(() => ({
    ...queries.myNodes(),
    enabled: readable() === false && mine() === true,
  }))

  const slugs = createMemo(() => [...parents().map((p) => p.slug), props.slug])

  const fallbackName = createMemo(() => {
    if (!myNodesQuery.isSuccess) return null
    return nameAt(myNodesQuery.data, slugs())
  })

  const reload = async () => {
    const p = path()
    await Promise.all([
      isRootLevel() && !MANAGES_ROLES ? queryClient.invalidateQueries({ queryKey: queryKeys.rootMembership(p) }) : Promise.resolve(),
      MANAGES_ROLES ? queryClient.invalidateQueries({ queryKey: queryKeys.membershipBindings(p) }) : Promise.resolve(),
      readable() === true ? queryClient.invalidateQueries({ queryKey: queryKeys.node(p) }) : Promise.resolve(),
    ])
  }

  const view = createMemo<NodeView | null>(() => {
    let membership: NodeView["membership"] = null
    if (MANAGES_ROLES) {
      if (!bindingsQuery.isSuccess) return null
      membership = bindingsQuery.data
    } else if (isRootLevel()) {
      if (!rootMembershipQuery.isSuccess) return null
      membership = {
        member_id: rootMembershipQuery.data.id,
        status: rootMembershipQuery.data.status,
      }
    } else {
      const rootMem = parents()[0]?.membership
      if (rootMem) {
        membership = { member_id: rootMem.member_id, status: rootMem.status }
      }
    }
    const node = nodeQuery.isSuccess ? nodeQuery.data : null
    return {
      kind: props.kind,
      slug: props.slug,
      path: path(),
      node,
      membership,
      name: node?.display_name ?? fallbackName() ?? props.slug,
      reload,
    }
  })

  const nextViews = createMemo<NodeView[]>(() => {
    const v = view()
    return v ? [...parents(), v] : parents()
  })

  createEffect(
    () => ({ d: depth(), v: view() }),
    ({ d, v }) => {
      if (v) report(d, v)
      return () => report(d, null)
    },
  )

  const loadError = createMemo(() => {
    if (isRootLevel() && !MANAGES_ROLES && rootMembershipQuery.isError) return rootMembershipQuery.error
    if (MANAGES_ROLES && bindingsQuery.isError) return bindingsQuery.error
    if (nodeQuery.isError) return nodeQuery.error
    return null
  })

  return (
    <Switch>
      <Match when={loadError()}>{(err) => <Unreachable error={err()} />}</Match>
      <Match when={!view()}>
        <LoadingState />
      </Match>
      <Match when={view()}>
        <ScopeContext value={nextViews}>
          <Outlet />
        </ScopeContext>
      </Match>
    </Switch>
  )
}

function nameAt(nodes: Node[], slugs: string[]): string | null {
  const at = slugs.length - 1
  for (const n of nodes) {
    const chain = [...n.ancestors, n]
    if (chain.length > at && slugs.every((s, i) => chain[i]!.slug === s)) return chain[at]!.display_name
  }
  return null
}

function Unreachable(props: { error: unknown }) {
  const can = useRouteChecks(() => ({ orgs: { method: "GET", path: "/user/nodes" } }))
  return (
    <div class="max-w-2xl space-y-4">
      <ErrorAlert error={props.error} />
      <Show when={can.orgs}>
        <Link to={ROOT_PATH as never} class="text-sm font-medium text-accent-text hover:underline underline-offset-2">
          Back to {getKind(ROOT_KIND).plural}
        </Link>
      </Show>
    </div>
  )
}
