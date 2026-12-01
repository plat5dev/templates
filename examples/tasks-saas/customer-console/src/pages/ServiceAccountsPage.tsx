import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { api } from "../api/endpoints"
import { queries, queryKeys } from "../api/queries"
import { isRoot } from "../api/tree"
import type { ServiceAccount } from "../api/types"
import { ErrorAlert } from "../components/ErrorAlert"
import { Icon } from "../components/icons"
import { NodeHead } from "../components/NodeHead"
import { RoleSelect } from "../components/RoleSelect"
import { ServiceAccountKeys } from "../components/ServiceAccountKeys"
import { Avatar, Card, CardBody, CopyButton, EmptyState, LoadingState, TextLink } from "../components/ui/Badge"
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
import { confirm, toast } from "../components/ui/overlays"
import { useNodeView } from "../org/nodeView"
import { useRouteChecks } from "../org/routeChecks"

/**
 * Members for machines belonging to this node: CI, backend jobs, integrations.
 * Full-width cards with Rename dialog, Delete confirm, and Collapsible keys manager.
 */
export function ServiceAccountsPage() {
  const view = useNodeView()
  const queryClient = useQueryClient()

  const [createOpen, setCreateOpen] = createSignal(false)
  const [name, setName] = createSignal("")
  const [role, setRole] = createSignal("")

  const [renaming, setRenaming] = createSignal<ServiceAccount | null>(null)
  const [renameText, setRenameText] = createSignal("")

  const [error, setError] = createSignal<unknown>(null)

  const accountsQuery = useQuery(() => queries.serviceAccounts(view().path))
  const accounts = createMemo(() => (accountsQuery.isSuccess ? accountsQuery.data : []))

  const firstSaPath = () =>
    accounts()[0] ? `${view().path}/service-accounts/${accounts()[0]!.id}` : null

  const can = useRouteChecks(
    () => ({
      create: { method: "POST", path: `${view().path}/service-accounts` },
      roles: { method: "GET", path: `${view().path}/roles` },
      rename: firstSaPath() ? { method: "PATCH", path: firstSaPath()! } : null,
      remove: firstSaPath() ? { method: "DELETE", path: firstSaPath()! } : null,
      keys: firstSaPath() ? { method: "GET", path: `${firstSaPath()!}/keys` } : null,
      createKey: firstSaPath() ? { method: "POST", path: `${firstSaPath()!}/keys` } : null,
      access: { method: "GET", path: `${view().path}/bindings` },
    }),
    () => !accountsQuery.isPending,
  )
  const creatable = () => can.create

  const rolesQuery = useQuery(() => ({
    ...queries.roles(view().path),
    enabled: can.create && can.roles,
  }))
  const roles = createMemo(() => (rolesQuery.isSuccess ? rolesQuery.data.roles : []))
  const externalAuthorizer = () => !can.roles || (rolesQuery.isSuccess && roles().length === 0)

  const createMutation = useMutation(() => ({
    mutationFn: (vars: { name: string; role?: string }) =>
      api.createServiceAccount(view().path, vars.name, vars.role),
    onSuccess: async (sa) => {
      setName("")
      setRole("")
      setError(null)
      setCreateOpen(false)
      toast.success(`Created ${sa.name}`)
      await queryClient.invalidateQueries({ queryKey: queryKeys.serviceAccounts(view().path) })
    },
    onError: (err) => setError(err),
  }))

  const renameMutation = useMutation(() => ({
    mutationFn: (vars: { id: string; name: string }) =>
      api.renameServiceAccount(view().path, vars.id, vars.name),
    onSuccess: async () => {
      setRenaming(null)
      setError(null)
      toast.success("Service account renamed")
      await queryClient.invalidateQueries({ queryKey: queryKeys.serviceAccounts(view().path) })
    },
    onError: (err) => setError(err),
  }))

  const deleteMutation = useMutation(() => ({
    mutationFn: (id: string) => api.deleteServiceAccount(view().path, id),
    onSuccess: async () => {
      setError(null)
      toast.success("Service account deleted")
      await queryClient.invalidateQueries({ queryKey: queryKeys.serviceAccounts(view().path) })
    },
    onError: (err) => setError(err),
  }))

  function onCreate(e: SubmitEvent) {
    e.preventDefault()
    if (!name().trim() || (!externalAuthorizer() && !role())) return
    setError(null)
    void createMutation.mutate({ name: name().trim(), role: externalAuthorizer() ? undefined : role() })
  }

  function onRenameSubmit(e: SubmitEvent) {
    e.preventDefault()
    const target = renaming()
    const next = renameText().trim()
    if (!target || !next || next === target.name) {
      setRenaming(null)
      return
    }
    setError(null)
    void renameMutation.mutate({ id: target.id, name: next })
  }

  async function onDelete(sa: ServiceAccount) {
    const yes = await confirm({
      title: `Delete "${sa.name}"?`,
      description: "All of its API keys will stop working immediately.",
      confirmLabel: "Delete service account",
      danger: true,
    })
    if (!yes) return
    void deleteMutation.mutate(sa.id)
  }

  return (
    <>
      <NodeHead
        title="Service accounts"
        section="service-accounts"
        actions={
          <Show when={creatable()}>
            <Button
              variant="primary"
              onClick={() => {
                setError(null)
                setCreateOpen(true)
              }}
            >
              <Icon name="plus" class="h-3.5 w-3.5" />
              New service account
            </Button>
          </Show>
        }
      />

      <ErrorAlert error={error()} onDismiss={() => setError(null)} />
      <Show when={accountsQuery.isError}>
        <ErrorAlert error={accountsQuery.error} />
      </Show>

      <Show when={!accountsQuery.isError}>
        <div class="space-y-4">
          <p class="text-sm text-text-2">
            {isRoot(view().kind)
              ? `For automation across ${view().name}: bind one wherever it needs to work.`
              : `Machine credentials owned by ${view().name}.`}{" "}
            Roles are managed on{" "}
            <TextLink allowed={can.access} to={`${view().path}/bindings`}>
              Access
            </TextLink>
            , where accounts from above that can reach it appear too.
          </p>

          <Switch>
            <Match when={accountsQuery.isPending}>
              <LoadingState />
            </Match>
            <Match when={accounts().length === 0}>
              <div class="rounded-xl border border-rule bg-surface">
                <EmptyState
                  title="No service accounts belong here"
                  description="Create a service account to issue scoped API keys for CI or backend jobs."
                  action={
                    <Show when={creatable()}>
                      <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                        New service account
                      </Button>
                    </Show>
                  }
                />
              </div>
            </Match>
            <Match when={accounts().length > 0}>
              <div class="space-y-3">
                <For each={accounts()}>
                  {(a) => (
                    <Card>
                      <CardBody class="space-y-3 p-4">
                        <div class="flex flex-wrap items-center justify-between gap-3">
                          <div class="flex min-w-0 items-center gap-3">
                            <Avatar text="SA" square />
                            <div class="min-w-0">
                              <div class="truncate font-medium text-text">{a.name}</div>
                              <div class="flex items-center gap-1 font-mono text-xs text-muted">
                                <span class="truncate">member {a.id}</span>
                                <CopyButton value={a.id} label="Member ID" />
                              </div>
                            </div>
                          </div>

                          <div class="flex items-center gap-2">
                            <Show when={can.rename}>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setError(null)
                                  setRenameText(a.name)
                                  setRenaming(a)
                                }}
                              >
                                Rename
                              </Button>
                            </Show>
                            <Show when={can.remove}>
                              <Button
                                size="sm"
                                variant="danger"
                                disabled={deleteMutation.isPending}
                                onClick={() => void onDelete(a)}
                              >
                                Delete
                              </Button>
                            </Show>
                          </div>
                        </div>

                        <Show when={can.keys}>
                          <ServiceAccountKeys
                            path={view().path}
                            serviceAccountId={a.id}
                            serviceAccountName={a.name}
                            canCreate={can.createKey}
                          />
                        </Show>
                      </CardBody>
                    </Card>
                  )}
                </For>
              </div>
            </Match>
          </Switch>
        </div>
      </Show>

      {/* Create Service Account dialog */}
      <Dialog open={createOpen()} onOpenChange={setCreateOpen}>
        <DialogBackdrop />
        <DialogContent>
          <form onSubmit={onCreate}>
            <DialogHeader>
              <DialogTitle>New service account</DialogTitle>
              <DialogDescription>
                Belongs to {view().name} and is deleted with it.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <ErrorAlert error={error()} onDismiss={() => setError(null)} />
              <Field name="sa_name">
                <FieldLabel>Name</FieldLabel>
                <Input
                  value={name()}
                  onValueChange={setName}
                  required
                  maxlength={128}
                  placeholder="deploy-bot"
                  autofocus
                />
              </Field>
              <Show when={!externalAuthorizer()}>
                <Field name="sa_role">
                  <FieldLabel>Initial role</FieldLabel>
                  <RoleSelect
                    roles={roles()}
                    value={role()}
                    onChange={setRole}
                  />
                  <FieldDescription>
                    Bound on {view().name}. Its own role, not bounded by yours.
                  </FieldDescription>
                </Field>
              </Show>
            </DialogBody>
            <DialogFooter>
              <DialogClose>Cancel</DialogClose>
              <Button
                type="submit"
                variant="primary"
                disabled={createMutation.isPending || !name().trim() || (!externalAuthorizer() && !role())}
              >
                {createMutation.isPending ? "Creating…" : "Create service account"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Rename Service Account dialog */}
      <Dialog open={renaming() !== null} onOpenChange={(next) => !next && setRenaming(null)}>
        <DialogBackdrop />
        <DialogContent>
          <form onSubmit={onRenameSubmit}>
            <DialogHeader>
              <DialogTitle>Rename service account</DialogTitle>
            </DialogHeader>
            <DialogBody>
              <ErrorAlert error={error()} onDismiss={() => setError(null)} />
              <Field name="sa_rename">
                <FieldLabel>Name</FieldLabel>
                <Input
                  value={renameText()}
                  onValueChange={setRenameText}
                  required
                  maxlength={128}
                  autofocus
                />
              </Field>
            </DialogBody>
            <DialogFooter>
              <DialogClose>Cancel</DialogClose>
              <Button
                type="submit"
                variant="primary"
                disabled={renameMutation.isPending || !renameText().trim()}
              >
                {renameMutation.isPending ? "Saving…" : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
