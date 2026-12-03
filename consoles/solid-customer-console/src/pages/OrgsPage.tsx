import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { Link, useLocation, useNavigate } from "@tanstack/solid-router"
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { hasCode } from "../api/client"
import { api } from "../api/endpoints"
import { queries, queryKeys } from "../api/queries"
import { getKind, KINDS, nodeHome, nodeHomeCheck, nodePath, ROOT_KIND, ROOT_PATH } from "../api/tree"
import type { Node } from "../api/types"
import { ErrorAlert } from "../components/ErrorAlert"
import { Icon } from "../components/icons"
import { initials } from "../components/initials"
import { Avatar, Badge, EmptyState, ListTitle, LoadingState, PageHead, Status } from "../components/ui/Badge"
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
import { useRouteChecks } from "../org/routeChecks"

/**
 * Organizations you can see, shared child nodes in orgs you can't open, deleted orgs to restore,
 * and a modal dialog for creating a new organization (also opened via `#create`).
 */
export function OrgsPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [tab, setTab] = createSignal<"active" | "elsewhere" | "deleted">("active")
  const [createOpen, setCreateOpen] = createSignal(false)
  const [name, setName] = createSignal("")
  const [error, setError] = createSignal<unknown>(null)
  const [expired, setExpired] = createSignal<ReadonlySet<string>>(new Set())

  const rootMeta = getKind(ROOT_KIND)
  const childMeta = rootMeta.child ? getKind(rootMeta.child) : null
  const rootLabelLower = rootMeta.label.toLowerCase()
  const rootPluralLower = rootMeta.plural.toLowerCase()
  const orgsQuery = useQuery(() => queries.myNodes(ROOT_KIND, false))
  const deletedQuery = useQuery(() => queries.myNodes(ROOT_KIND, true))
  const allNodesQuery = useQuery(() => queries.myNodes())

  const orgs = createMemo(() => (orgsQuery.isSuccess ? orgsQuery.data : []))
  const deleted = createMemo(() => (deletedQuery.isSuccess ? deletedQuery.data : []))

  const sharedNodes = createMemo(() => {
    if (!orgsQuery.isSuccess || !allNodesQuery.isSuccess) return []
    const orgIds = new Set(orgs().map((o) => o.id))
    const outside = allNodesQuery.data.filter((n) => !orgIds.has(n.root_id))
    const ids = new Set(outside.map((n) => n.id))
    return outside.filter((n) => !n.ancestors.some((a) => ids.has(a.id)))
  })

  const can = useRouteChecks<"create" | "restore" | `open:${string}`>(
    () => {
      const firstDeleted = deleted()[0]
      return {
        create: { method: "POST", path: ROOT_PATH },
        restore: firstDeleted ? { method: "POST", path: `${nodePath(firstDeleted)}/restore` } : null,
        ...Object.fromEntries(
          [...orgs(), ...sharedNodes()].map((n) => [
            `open:${n.id}`,
            { method: "GET", path: nodeHomeCheck(nodePath(n), n.kind) } as const,
          ]),
        ),
      }
    },
    () => !orgsQuery.isPending && !deletedQuery.isPending && !allNodesQuery.isPending,
  )

  // Scope bar's "Create organization" navigates to `/orgs#create`.
  createEffect(
    () => ({ hash: location().hash, allowed: can.create }),
    ({ hash, allowed }) => {
      if ((hash === "create" || hash === "#create") && allowed) {
        setCreateOpen(true)
        void navigate({ to: ROOT_PATH as never, hash: "", replace: true })
      }
    },
  )

  const createMutation = useMutation(() => ({
    mutationFn: (displayName: string) => api.createOrg(displayName),
    onSuccess: async (org) => {
      setName("")
      setError(null)
      setCreateOpen(false)
      await queryClient.invalidateQueries({ queryKey: queryKeys.allMyNodes() })
      toast.success(`Created ${org.display_name}`)
      void navigate({ to: nodeHome(org) as never })
    },
    onError: (err) => setError(err),
  }))

  const restoreMutation = useMutation(() => ({
    mutationFn: (org: Node) => api.restoreNode(nodePath(org)),
    onSuccess: async (org) => {
      setError(null)
      await queryClient.invalidateQueries({ queryKey: queryKeys.allMyNodes() })
      toast.success(`Restored ${org.display_name}`)
    },
    onError: (err, org) => {
      if (hasCode(err, "GRACE_EXPIRED")) {
        setExpired((prev) => new Set(prev).add(org.id))
      }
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
      <PageHead
        eyebrow={`/user/nodes?kind=${ROOT_KIND}`}
        title={rootMeta.plural}
        lede={`Pick a ${rootMeta.label.toLowerCase()} to work in, or create a new one.`}
        actions={
          <Show when={can.create}>
            <Button
              variant="primary"
              onClick={() => {
                setError(null)
                setCreateOpen(true)
              }}
            >
              <Icon name="plus" class="h-3.5 w-3.5" />
              New {rootMeta.label.toLowerCase()}
            </Button>
          </Show>
        }
      />

      <ErrorAlert error={error()} onDismiss={() => setError(null)} />
      <Show when={orgsQuery.isError}>
        <ErrorAlert error={orgsQuery.error} />
      </Show>

      <Tabs value={tab()} onValueChange={(v) => v && setTab(v as "active" | "elsewhere" | "deleted")}>
        <TabsList aria-label={`${rootMeta.label} views`}>
          <TabsTab value="active">
            Active
            <Show when={orgsQuery.isSuccess}>
              <Badge variant="muted">{orgs().length}</Badge>
            </Show>
          </TabsTab>
          <Show when={sharedNodes().length > 0}>
            <TabsTab value="elsewhere">
              Shared with me
              <Badge variant="accent">{sharedNodes().length}</Badge>
            </TabsTab>
          </Show>
          <Show when={deleted().length > 0}>
            <TabsTab value="deleted">
              Deleted
              <Badge variant="muted">{deleted().length}</Badge>
            </TabsTab>
          </Show>
        </TabsList>

        <TabsPanel value="active">
          <Switch>
            <Match when={orgsQuery.isPending}>
              <LoadingState />
            </Match>
            <Match when={orgs().length === 0}>
              <div class="rounded-xl border border-rule bg-surface">
                <EmptyState
                  title={`No ${rootPluralLower} yet`}
                  description={`Create your first ${rootLabelLower} or redeem an invite link from your profile menu.`}
                  action={
                    <Show when={can.create}>
                      <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                        New {rootLabelLower}
                      </Button>
                    </Show>
                  }
                />
              </div>
            </Match>
            <Match when={orgs().length > 0}>
              <div class="grid gap-3 sm:grid-cols-2">
                <For each={orgs()}>
                  {(org) => {
                    const allowed = () => can[`open:${org.id}`]
                    return (
                      <Show
                        when={allowed()}
                        fallback={
                          <div class="flex items-center gap-3.5 rounded-xl border border-rule bg-surface p-4">
                            <Avatar text={initials(org.display_name)} square />
                            <div class="min-w-0 flex-1">
                              <div class="truncate font-medium text-text">{org.display_name}</div>
                              <div class="truncate font-mono text-xs text-muted">{nodePath(org)}</div>
                            </div>
                          </div>
                        }
                      >
                        <Link
                          to={nodeHome(org) as never}
                          class="group flex items-center gap-3.5 rounded-xl border border-rule bg-surface p-4 no-underline transition-colors hover:border-rule-strong hover:bg-surface-2/40"
                        >
                          <Avatar text={initials(org.display_name)} square />
                          <div class="min-w-0 flex-1">
                            <div class="truncate font-medium text-text group-hover:text-accent-text">
                              {org.display_name}
                            </div>
                            <div class="truncate font-mono text-xs text-muted">{nodePath(org)}</div>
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

        <TabsPanel value="elsewhere">
          <div class="space-y-3">
            <p class="text-sm text-text-2">
              {childMeta ? childMeta.plural : "Nodes"} you can reach in {rootPluralLower} you can&apos;t open directly.
            </p>
            <div class="divide-y divide-rule rounded-xl border border-rule bg-surface">
              <For each={sharedNodes()}>
                {(n) => (
                  <div class="flex items-center justify-between gap-4 px-4 py-3">
                    <div class="min-w-0">
                      <ListTitle allowed={can[`open:${n.id}`]} to={nodeHome(n)}>
                        {n.display_name}
                      </ListTitle>
                      <div class="text-xs text-muted">
                        {KINDS[n.kind]?.label ?? n.kind} in {n.ancestors.map((a) => a.display_name).join(" / ")}
                      </div>
                    </div>
                    <Badge variant="accent">Shared</Badge>
                  </div>
                )}
              </For>
            </div>
          </div>
        </TabsPanel>

        <TabsPanel value="deleted">
          <div class="divide-y divide-rule rounded-xl border border-rule bg-surface">
            <For each={deleted()}>
              {(org) => (
                <div class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div class="min-w-0 space-y-0.5">
                    <div class="flex items-center gap-2">
                      <span class="font-medium text-text">{org.display_name}</span>
                      <Status value="deleted" />
                    </div>
                    <div class="text-xs text-muted">
                      {expired().has(org.id)
                        ? "Can no longer be restored."
                        : `Restorable until ${new Date(org.purge_after!).toLocaleString()}`}
                    </div>
                  </div>
                  <Show when={can.restore && !expired().has(org.id)}>
                    <Button
                      size="sm"
                      disabled={restoreMutation.isPending}
                      onClick={() => void restoreMutation.mutate(org)}
                    >
                      Restore
                    </Button>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </TabsPanel>
      </Tabs>

      <Dialog open={createOpen()} onOpenChange={setCreateOpen}>
        <DialogBackdrop />
        <DialogContent>
          <form onSubmit={onCreate}>
            <DialogHeader>
              <DialogTitle>New {rootLabelLower}</DialogTitle>
              <DialogDescription>
                You receive the creator&apos;s role in it. Its slug comes from the name.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <ErrorAlert error={error()} onDismiss={() => setError(null)} />
              <Field name="org_name">
                <FieldLabel>Name</FieldLabel>
                <Input
                  value={name()}
                  onValueChange={setName}
                  required
                  maxlength={128}
                  placeholder="Acme"
                  autofocus
                />
                <FieldDescription>Display name shown across the console.</FieldDescription>
              </Field>
            </DialogBody>
            <DialogFooter>
              <DialogClose>Cancel</DialogClose>
              <Button type="submit" variant="primary" disabled={createMutation.isPending || !name().trim()}>
                {createMutation.isPending ? "Creating…" : `Create ${rootLabelLower}`}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
