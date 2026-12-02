import { useInfiniteQuery } from "@tanstack/solid-query"
import { createMemo, For, Match, Show, Switch } from "solid-js"
import { queries } from "../api/queries"
import type { AuditEvent } from "../api/types"
import { AuditEventRow } from "../components/AuditEventRow"
import { ErrorAlert } from "../components/ErrorAlert"
import { memberName } from "../components/names"
import { NodeHead } from "../components/NodeHead"
import { EmptyState, LoadingState } from "../components/ui/Badge"
import { Button } from "../components/ui/Button"
import { useNodeView, useRootView } from "../org/nodeView"
import { useRouteChecks } from "../org/routeChecks"
import { useMembers } from "../org/useMembers"

/** A node's audit log, and everything below it, cursor-paginated via TanStack Query. */
export function AuditPage() {
  const view = useNodeView()
  const root = useRootView()

  // Read-only page; its batch carries the sidebar, scope bar, and profile menu checks.
  useRouteChecks(() => ({}))

  const auditQuery = useInfiniteQuery(() => queries.auditEvents(view().path))

  const events = createMemo(() =>
    auditQuery.isSuccess ? auditQuery.data.pages.flatMap((p) => p.audit_events) : [],
  )

  const actors = useMembers(
    () => root().path,
    () => events().map((e) => e.actor.member_id),
  )

  function actor(e: AuditEvent): string {
    if (e.actor.type === "system") return e.actor.ref ? `System (${e.actor.ref})` : "System"
    if (e.actor.type === "support") return e.actor.ref ? `Support (${e.actor.ref})` : "Support"
    const id = e.actor.member_id
    if (!id) return "Someone"
    if (id === view().membership?.member_id) return "You"
    const m = actors().get(id)
    return m ? memberName(m) : id
  }

  return (
    <>
      <NodeHead
        title="Audit log"
        section="audit-events"
        lede={
          <>
            Every change in <strong class="font-medium text-text">{view().name}</strong> and below it.
          </>
        }
      />

      <Show when={auditQuery.isError}>
        <ErrorAlert error={auditQuery.error} />
      </Show>

      <Switch>
        <Match when={auditQuery.isPending}>
          <LoadingState />
        </Match>
        <Match when={auditQuery.isSuccess}>
          <div class="space-y-4">
            <Show
              when={events().length > 0}
              fallback={
                <div class="rounded-xl border border-rule bg-surface">
                  <EmptyState title="No events yet" />
                </div>
              }
            >
              <div class="divide-y divide-rule rounded-xl border border-rule bg-surface">
                <For each={events()}>{(e) => <AuditEventRow event={e} actor={actor(e)} />}</For>
              </div>
            </Show>

            <Show when={auditQuery.hasNextPage}>
              <div>
                <Button
                  size="sm"
                  disabled={auditQuery.isFetchingNextPage}
                  onClick={() => void auditQuery.fetchNextPage()}
                >
                  {auditQuery.isFetchingNextPage ? "Loading…" : "Load older events"}
                </Button>
              </div>
            </Show>
          </div>
        </Match>
      </Switch>
    </>
  )
}
