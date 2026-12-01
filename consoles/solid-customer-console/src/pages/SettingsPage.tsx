import { useMutation, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import { createEffect, createSignal, Show } from "solid-js"
import { api } from "../api/endpoints"
import { queryKeys } from "../api/queries"
import { getKind, HAS_AUTHORIZER, isRoot, MANAGES_ROLES, ROOT_PATH } from "../api/tree"
import { ErrorAlert } from "../components/ErrorAlert"
import { NodeHead } from "../components/NodeHead"
import { Card, CardBody, CardFoot, CardHead, CopyButton } from "../components/ui/Badge"
import { Button } from "../components/ui/Button"
import { Field, FieldDescription, FieldLabel, Input } from "../components/ui/Field"
import { confirm, toast } from "../components/ui/overlays"
import { useNodeView, useNodeViews } from "../org/nodeView"
import { useRouteChecks } from "../org/routeChecks"

/** A node's name, your access to it, leaving (on the org), and deleting it. */
export function SettingsPage() {
  const view = useNodeView()
  const views = useNodeViews()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [name, setName] = createSignal("")
  const [error, setError] = createSignal<unknown>(null)

  createEffect(
    () => view().node?.display_name ?? "",
    (displayName) => {
      setName(displayName)
    },
  )

  const kind = () => getKind(view().kind)
  const kindLower = () => kind().label.toLowerCase()
  const root = () => isRoot(view().kind)
  const parent = () => views()[views().length - 2]

  const can = useRouteChecks(() => ({
    rename: { method: "PATCH", path: view().path },
    remove: { method: "DELETE", path: view().path },
    leave: root() ? { method: "DELETE", path: `${view().path}/membership` } : null,
  }))

  const renameMutation = useMutation(() => ({
    mutationFn: (nextName: string) => api.renameNode(view().path, nextName),
    onSuccess: async () => {
      setError(null)
      await view().reload()
      if (root()) await queryClient.invalidateQueries({ queryKey: queryKeys.allMyNodes() })
      toast.success("Settings saved")
    },
    onError: (err) => setError(err),
  }))

  const leaveMutation = useMutation(() => ({
    mutationFn: () => api.leave(view().path),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.allMyNodes() })
      toast.success(`Left ${view().name}`)
      void navigate({ to: ROOT_PATH as never })
    },
    onError: (err) => setError(err),
  }))

  const deleteMutation = useMutation(() => ({
    mutationFn: () => api.deleteNode(view().path),
    onSuccess: async () => {
      toast.success(`Deleted ${view().name}`)
      if (root()) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.allMyNodes() })
        void navigate({ to: ROOT_PATH as never })
      } else {
        const p = parent()!
        const col = getKind(view().kind).collection
        await queryClient.invalidateQueries({ queryKey: queryKeys.allChildren(p.path, col) })
        void navigate({ to: `${p.path}/${col}` as never })
      }
    },
    onError: (err) => setError(err),
  }))

  function onSave(e: SubmitEvent) {
    e.preventDefault()
    if (!can.rename || !name().trim()) return
    setError(null)
    void renameMutation.mutate(name().trim())
  }

  async function onLeave() {
    const yes = await confirm({
      title: `Leave ${view().name}?`,
      description: MANAGES_ROLES
        ? `Your roles in this ${kindLower()} will be removed.`
        : `Your membership in this ${kindLower()} will be removed.`,
      confirmLabel: `Leave ${kindLower()}`,
      danger: true,
    })
    if (!yes) return
    setError(null)
    void leaveMutation.mutate()
  }

  async function onDelete() {
    const yes = await confirm({
      title: `Delete ${view().name}?`,
      description: `Everything in this ${kindLower()} stops working until it is restored before the grace period ends.`,
      confirmLabel: `Delete ${kindLower()}`,
      danger: true,
    })
    if (!yes) return
    setError(null)
    void deleteMutation.mutate()
  }

  const rolesSummary = () => {
    const bindings = view().membership?.bindings
    if (!MANAGES_ROLES || bindings === undefined) return "Managed by external authorizer"
    if (bindings.length === 0) return "none here"
    return bindings
      .map((b) => {
        const at = views().find((v) => v.node?.id === b.node_id)
        return b.inherited ? `${b.role} (from ${at?.name ?? "above"})` : b.role
      })
      .join(", ")
  }

  const permissionsSummary = () => {
    const perms = view().membership?.permissions
    if (HAS_AUTHORIZER || !MANAGES_ROLES || perms === undefined) return "Managed by external authorizer"
    if (perms.includes("*")) return "every permission (*)"
    return perms.join(", ") || "none"
  }

  return (
    <>
      <NodeHead title="Settings" section="settings" />
      <ErrorAlert error={error()} onDismiss={() => setError(null)} />

      <div class="max-w-2xl space-y-5">
        <Show when={view().node}>
          {(node) => (
            <form onSubmit={onSave}>
              <Card>
                <CardHead>
                  <h2 class="text-sm font-semibold text-text">{kind().label}</h2>
                </CardHead>
                <CardBody>
                  <Field name="node_name">
                    <FieldLabel>Name</FieldLabel>
                    <Input
                      value={name()}
                      onValueChange={setName}
                      readonly={!can.rename}
                      required
                      maxlength={128}
                    />
                    <FieldDescription>
                      The slug is in every path and never changes. The name is only a display label.
                    </FieldDescription>
                  </Field>

                  <dl class="grid gap-x-6 gap-y-2.5 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
                    <dt class="text-muted">Slug</dt>
                    <dd class="flex items-center gap-1.5">
                      <code class="text-xs text-text">{node().slug}</code>
                      <CopyButton value={node().slug} label="Slug" />
                    </dd>
                    <dt class="text-muted">ID</dt>
                    <dd class="flex items-center gap-1.5">
                      <code class="text-xs text-text select-all break-all">{node().id}</code>
                      <CopyButton value={node().id} label="ID" />
                    </dd>
                  </dl>
                </CardBody>
                <Show when={can.rename}>
                  <CardFoot>
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={
                        renameMutation.isPending ||
                        !name().trim() ||
                        name().trim() === node().display_name
                      }
                    >
                      {renameMutation.isPending ? "Saving…" : "Save changes"}
                    </Button>
                  </CardFoot>
                </Show>
              </Card>
            </form>
          )}
        </Show>

        <Card>
          <CardHead>
            <h2 class="text-sm font-semibold text-text">Your access</h2>
          </CardHead>
          <CardBody>
            <dl class="grid gap-x-6 gap-y-2.5 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
              <Show when={view().membership}>
                {(membership) => (
                  <>
                    <dt class="text-muted">Member ID</dt>
                    <dd class="flex items-center gap-1.5">
                      <code class="text-xs text-text break-all">{membership().member_id}</code>
                      <CopyButton value={membership().member_id} label="Member ID" />
                    </dd>
                  </>
                )}
              </Show>
              <dt class="text-muted">Roles</dt>
              <dd class="text-text">{rolesSummary()}</dd>
              <dt class="text-muted">Permissions</dt>
              <dd class="font-mono text-xs text-text-2 break-words">{permissionsSummary()}</dd>
            </dl>
          </CardBody>
          <Show when={can.leave}>
            <CardFoot class="justify-end">
              <Button variant="danger" disabled={leaveMutation.isPending} onClick={() => void onLeave()}>
                Leave {kindLower()}
              </Button>
            </CardFoot>
          </Show>
        </Card>

        <Show when={can.remove}>
          <Card danger>
            <CardHead>
              <h2 class="text-sm font-semibold text-danger">Delete {kindLower()}</h2>
            </CardHead>
            <CardBody>
              <p class="text-sm text-text-2">
                Deletes <strong class="font-medium text-text">{view().name}</strong>
                {root() ? " and everything in it" : ""}. It can be restored until the deployment&apos;s grace
                period ends, from{" "}
                {root() ? kind().plural : `deleted ${kind().plural.toLowerCase()}`}; then it
                is purged.
              </p>
            </CardBody>
            <CardFoot>
              <Button variant="danger" disabled={deleteMutation.isPending} onClick={() => void onDelete()}>
                Delete {view().name}
              </Button>
            </CardFoot>
          </Card>
        </Show>
      </div>
    </>
  )
}
