import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { Link, useLocation, useNavigate } from "@tanstack/solid-router"
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { hasCode } from "../api/client"
import { api } from "../api/endpoints"
import { queries, queryKeys } from "../api/queries"
import { getKind, nodeHome, nodeHomeCheck, nodePath, type KindName } from "../api/tree"
import type { Node } from "../api/types"
import { ErrorAlert } from "../components/ErrorAlert"
import { Icon } from "../components/icons"
import { NodeHead } from "../components/NodeHead"
import { Badge, EmptyState, LoadingState, Status } from "../components/ui/Badge"
import { Button } from "../components/ui/Button"
import {
  Dialog,
  DialogBackdrop,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/Dialog"
import { Field, FieldDescription, FieldLabel, Input } from "../components/ui/Field"
import { toast } from "../components/ui/overlays"
import { Tabs, TabsList, TabsPanel, TabsTab } from "../components/ui/Tabs"
import { useNodeView } from "../org/nodeView"
import { useRouteChecks } from "../org/routeChecks"

/**
 * A node's children of one kind (e.g. an organization's projects).
 * Full-width grid with Active / Deleted tabs and a modal Create dialog.
 */
export function ChildrenPage(props: { kind: KindName }) {
  const parent = useNodeView()
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()

  const meta = () => getKind(props.kind)
  const noun = () => meta().label.toLowerCase()
  const nouns = () => meta().plural.toLowerCase()

  const [tab, setTab] = createSignal<"active" | "deleted">("active")
  const [createOpen, setCreateOpen] = createSignal(false)
  const [name, setName] = createSignal("")
  const [error, setError] = createSignal<unknown>(null)
  const [expired, setExpired] = createSignal<ReadonlySet<string>>(new Set())
  const [parentDeleted, setParentDeleted] = createSignal(false)

  const childrenQuery = useQuery(() => queries.children(parent().path, meta().collection, false))
  const deletedQuery = useQuery(() => ({
    ...queries.children(parent().path, meta().collection, true),
    enabled: tab() === "deleted",
  }))

  const children = createMemo(() => (childrenQuery.isSuccess ? childrenQuery.data : []))
  const deleted = createMemo(() => (deletedQuery.isSuccess ? deletedQuery.data : []))

  const can = useRouteChecks<"create" | "restore" | `open:${string}`>(
    () => {
      const firstDeleted = deleted()[0]
      return {
        create: { method: "POST", path: `${parent().path}/${meta().collection}` },
        restore: firstDeleted ? { method: "POST", path: `${nodePath(firstDeleted)}/restore` } : null,
        ...Object.fromEntries(
          children().map((c) => [
            `open:${c.id}`,
            { method: "GET", path: nodeHomeCheck(nodePath(c), c.kind) } as const,
          ]),
        ),
      }
    },
    () => !childrenQuery.isPending,
  )

  // Scope bar's "Create …" opens here at `#create`.
  createEffect(
    () => ({ hash: location().hash, allowed: can.create && !parentDeleted() }),
    ({ hash, allowed }) => {
      if ((hash === "create" || hash === "#create") && allowed) {
        setCreateOpen(true)
        void navigate({ to: location().pathname as never, hash: "", replace: true })
      }
    },
  )

  const createMutation = useMutation(() => ({
    mutationFn: (displayName: string) => api.createChild(parent().path, meta().collection, displayName),
    onSuccess: async (created) => {
      setName("")
      setError(null)
      setCreateOpen(false)
      await queryClient.invalidateQueries({
        queryKey: queryKeys.allChildren(parent().path, meta().collection),
      })
      toast.success(`Created ${created.display_name}`)
      void navigate({ to: nodeHome(created) as never })
    },
    onError: (err) => {
      if (hasCode(err, "PARENT_DELETED")) setParentDeleted(true)
      setError(err)
    },
  }))

  const restoreMutation = useMutation(() => ({
    mutationFn: (node: Node) => api.restoreNode(nodePath(node)),
    onSuccess: async (restored) => {
      setError(null)
      await queryClient.invalidateQueries({
        queryKey: queryKeys.allChildren(parent().path, meta().collection),
      })
      toast.success(`Restored ${restored.display_name}`)
    },
    onError: (err, node) => {
      if (hasCode(err, "GRACE_EXPIRED")) setExpired((prev) => new Set(prev).add(node.id))
      if (hasCode(err, "PARENT_DELETED")) setParentDeleted(true)
      setError(err)
    },
  }))

  function onCreate(e: SubmitEvent) {
    e.preventDefault()
    if (!name().trim()) return
    setError(null)
    void createMutation.mutate(name().trim())
  }

  return (
    <>
      <NodeHead
        title={meta().plural}
        section={meta().collection}
        lede={
          <>
            The {nouns()} you can see in <strong class="font-medium text-text">{parent().name}</strong>.
          </>
        }
        actions={
          <Show when={can.create && !parentDeleted()}>
            <Button
              variant="primary"
              onClick={() => {
                setError(null)
                setCreateOpen(true)
              }}
            >
              <Icon name="plus" class="h-3.5 w-3.5" />
              New {noun()}
            </Button>
          </Show>
        }
      />

      <ErrorAlert error={error()} onDismiss={() => setError(null)} />
      <Show when={childrenQuery.isError}>
        <ErrorAlert error={childrenQuery.error} />
      </Show>

      <Tabs value={tab()} onValueChange={(v) => v && setTab(v as "active" | "deleted")}>
        <TabsList aria-label={`${meta().plural} filter`}>
          <TabsTab value="active">
            Active
            <Show when={childrenQuery.isSuccess}>
              <Badge variant="muted">{children().length}</Badge>
            </Show>
          </TabsTab>
          <TabsTab value="deleted">
            Deleted
            <Show when={deletedQuery.isSuccess && deleted().length > 0}>
              <Badge variant="muted">{deleted().length}</Badge>
            </Show>
          </TabsTab>
        </TabsList>

        <TabsPanel value="active">
          <Switch>
            <Match when={childrenQuery.isPending}>
              <LoadingState />
            </Match>
            <Match when={children().length === 0}>
              <div class="rounded-xl border border-rule bg-surface">
                <EmptyState
                  title={`No ${nouns()} yet`}
                  description={`Create a ${noun()} in ${parent().name} to start organizing work.`}
                  action={
                    <Show when={can.create && !parentDeleted()}>
                      <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                        New {noun()}
                      </Button>
                    </Show>
                  }
                />
              </div>
            </Match>
            <Match when={children().length > 0}>
              <div class="grid gap-3 sm:grid-cols-2">
                <For each={children()}>
                  {(child) => {
                    const allowed = () => can[`open:${child.id}`]
                    return (
                      <Show
                        when={allowed()}
                        fallback={
                          <div class="rounded-xl border border-rule bg-surface p-4">
                            <div class="truncate font-medium text-text">{child.display_name}</div>
                            <div class="mt-0.5 truncate font-mono text-xs text-muted">{child.slug}</div>
                          </div>
                        }
                      >
                        <Link
                          to={nodeHome(child) as never}
                          class="group flex items-center justify-between gap-3 rounded-xl border border-rule bg-surface p-4 no-underline transition-colors hover:border-rule-strong hover:bg-surface-2/40"
                        >
                          <div class="min-w-0">
                            <div class="truncate font-medium text-text group-hover:text-accent-text">
                              {child.display_name}
                            </div>
                            <div class="mt-0.5 truncate font-mono text-xs text-muted">{child.slug}</div>
                          </div>
                          <Icon
                            name="chevronRight"
                            class="text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-text"
                          />
                        </Link>
                      </Show>
                    )
                  }}
                </For>
              </div>
            </Match>
          </Switch>
        </TabsPanel>

        <TabsPanel value="deleted">
          <Show when={deletedQuery.isError}>
            <ErrorAlert error={deletedQuery.error} />
          </Show>
          <Switch>
            <Match when={deletedQuery.isPending}>
              <LoadingState />
            </Match>
            <Match when={deleted().length === 0}>
              <div class="rounded-xl border border-rule bg-surface">
                <EmptyState title={`No deleted ${nouns()}`} />
              </div>
            </Match>
            <Match when={deleted().length > 0}>
              <div class="divide-y divide-rule rounded-xl border border-rule bg-surface">
                <For each={deleted()}>
                  {(c) => (
                    <div class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                      <div class="min-w-0 space-y-0.5">
                        <div class="flex items-center gap-2">
                          <span class="font-medium text-text">{c.display_name}</span>
                          <Status value="deleted" />
                        </div>
                        <div class="text-xs text-muted">
                          {expired().has(c.id)
                            ? "Can no longer be restored."
                            : `Restorable until ${new Date(c.purge_after!).toLocaleString()}`}
                        </div>
                      </div>
                      <Show when={can.restore && !parentDeleted() && !expired().has(c.id)}>
                        <Button
                          size="sm"
                          disabled={restoreMutation.isPending}
                          onClick={() => void restoreMutation.mutate(c)}
                        >
                          Restore
                        </Button>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </Match>
          </Switch>
        </TabsPanel>
      </Tabs>

      <Dialog open={createOpen()} onOpenChange={setCreateOpen}>
        <DialogBackdrop />
        <DialogContent>
          <form onSubmit={onCreate}>
            <DialogHeader>
              <DialogTitle>New {noun()}</DialogTitle>
              <DialogDescription>
                Its slug is derived from the name and never changes.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <ErrorAlert error={error()} onDismiss={() => setError(null)} />
              <Field name="child_name">
                <FieldLabel>Name</FieldLabel>
                <Input
                  value={name()}
                  onValueChange={setName}
                  required
                  maxlength={128}
                  placeholder="Web app"
                  autofocus
                />
                <FieldDescription>Used as the display label inside {parent().name}.</FieldDescription>
              </Field>
            </DialogBody>
            <DialogFooter>
              <DialogClose>Cancel</DialogClose>
              <Button type="submit" variant="primary" disabled={createMutation.isPending || !name().trim()}>
                {createMutation.isPending ? "Creating…" : `Create ${noun()}`}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
