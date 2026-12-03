import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { api } from "../api/endpoints"
import { queries, queryKeys } from "../api/queries"
import { getKind } from "../api/tree"
import type { CreatedKey } from "../api/types"
import { ErrorAlert } from "../components/ErrorAlert"
import { Icon } from "../components/icons"
import { KeyRow } from "../components/KeyRow"
import { NodeHead } from "../components/NodeHead"
import { EmptyState, LoadingState, SecretBox } from "../components/ui/Badge"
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

/** Org-scoped member API keys: each acts as you only inside this organization. */
export function MemberKeysPage() {
  const org = useNodeView()
  const queryClient = useQueryClient()
  const rootLabelLower = () => getKind(org().kind).label.toLowerCase()

  const [createOpen, setCreateOpen] = createSignal(false)
  const [name, setName] = createSignal("")
  const [created, setCreated] = createSignal<CreatedKey | null>(null)
  const [error, setError] = createSignal<unknown>(null)

  const keysQuery = useQuery(() => queries.membershipKeys(org().path))
  const keys = createMemo(() => (keysQuery.isSuccess ? keysQuery.data : []))
  const liveKey = () => keys().find((k) => !k.revoked_at)

  const can = useRouteChecks(
    () => ({
      create: { method: "POST", path: `${org().path}/membership/keys` },
      revoke: liveKey() ? { method: "DELETE", path: `${org().path}/membership/keys/${liveKey()!.id}` } : null,
    }),
    () => !keysQuery.isPending,
  )

  const createMutation = useMutation(() => ({
    mutationFn: (keyName: string) => api.createMembershipKey(org().path, keyName),
    onSuccess: async (key) => {
      setCreated(key)
      setName("")
      setError(null)
      setCreateOpen(false)
      toast.success("Member API key created")
      await queryClient.invalidateQueries({ queryKey: queryKeys.membershipKeys(org().path) })
    },
    onError: (err) => setError(err),
  }))

  const revokeMutation = useMutation(() => ({
    mutationFn: (keyId: string) => api.revokeMembershipKey(org().path, keyId),
    onSuccess: async (_, keyId) => {
      if (created()?.id === keyId) setCreated(null)
      setError(null)
      toast.success("Member API key revoked")
      await queryClient.invalidateQueries({ queryKey: queryKeys.membershipKeys(org().path) })
    },
    onError: (err) => setError(err),
  }))

  function onCreate(e: SubmitEvent) {
    e.preventDefault()
    setError(null)
    void createMutation.mutate(name().trim())
  }

  async function onRevoke(id: string) {
    const yes = await confirm({
      title: "Revoke this member key?",
      description: `Any bot or script using this key will immediately lose access to this ${rootLabelLower()}.`,
      confirmLabel: "Revoke key",
      danger: true,
    })
    if (!yes) return
    void revokeMutation.mutate(id)
  }

  return (
    <>
      <NodeHead
        title="API keys"
        section="membership/keys"
        lede={`Keys that act as you only inside this ${rootLabelLower()}. They are deleted automatically if you leave or are removed.`}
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
              Create key
            </Button>
          </Show>
        }
      />

      <ErrorAlert error={error()} onDismiss={() => setError(null)} />
      <Show when={keysQuery.isError}>
        <ErrorAlert error={keysQuery.error} />
      </Show>

      <Show when={created()}>
        {(k) => (
          <SecretBox
            title="Copy now. This key is not shown again."
            value={k().key}
            onDismiss={() => setCreated(null)}
            hint={
              <>
                Send it as <code class="text-text">Authorization: Bearer {k().key_prefix}…</code>. Scoped only to{" "}
                <strong class="font-medium text-text">{org().name}</strong>.
              </>
            }
          />
        )}
      </Show>

      <Switch>
        <Match when={keysQuery.isPending}>
          <LoadingState />
        </Match>
        <Match when={keys().length === 0}>
          <div class="rounded-xl border border-rule bg-surface">
            <EmptyState
              title="No member keys yet"
              description={`Create a key to let a bot or script act as you inside this ${rootLabelLower()} only.`}
              action={
                <Show when={can.create}>
                  <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                    Create key
                  </Button>
                </Show>
              }
            />
          </div>
        </Match>
        <Match when={keys().length > 0}>
          <div class="divide-y divide-rule rounded-xl border border-rule bg-surface">
            <For each={keys()}>
              {(k) => <KeyRow k={k} onRevoke={can.revoke ? () => void onRevoke(k.id) : undefined} />}
            </For>
          </div>
        </Match>
      </Switch>

      <Dialog open={createOpen()} onOpenChange={setCreateOpen}>
        <DialogBackdrop />
        <DialogContent>
          <form onSubmit={onCreate}>
            <DialogHeader>
              <DialogTitle>New member key</DialogTitle>
              <DialogDescription>
                Acts with your roles only inside {org().name}. Admins can view and revoke it.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <ErrorAlert error={error()} onDismiss={() => setError(null)} />
              <Field name="member_key_name">
                <FieldLabel>Name</FieldLabel>
                <Input
                  value={name()}
                  onValueChange={setName}
                  maxlength={128}
                  placeholder="org-bot"
                  autofocus
                />
                <FieldDescription>Optional label so you remember where this key is used.</FieldDescription>
              </Field>
            </DialogBody>
            <DialogFooter>
              <DialogClose>Cancel</DialogClose>
              <Button type="submit" variant="primary" disabled={createMutation.isPending}>
                {createMutation.isPending ? "Creating…" : "Create key"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
