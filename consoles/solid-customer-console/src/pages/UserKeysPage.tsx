import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { api } from "../api/endpoints"
import { queries, queryKeys } from "../api/queries"
import { getKind, ROOT_KIND } from "../api/tree"
import type { CreatedKey } from "../api/types"
import { ErrorAlert } from "../components/ErrorAlert"
import { Icon } from "../components/icons"
import { KeyRow } from "../components/KeyRow"
import { EmptyState, LoadingState, PageHead, SecretBox } from "../components/ui/Badge"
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
import { useRouteChecks } from "../org/routeChecks"

/** Personal API keys: each acts as you across every organization you belong to. */
export function UserKeysPage() {
  const queryClient = useQueryClient()
  const rootMeta = getKind(ROOT_KIND)
  const rootLabelLower = rootMeta.label.toLowerCase()
  const rootPluralLower = rootMeta.plural.toLowerCase()

  const [createOpen, setCreateOpen] = createSignal(false)
  const [name, setName] = createSignal("")
  const [created, setCreated] = createSignal<CreatedKey | null>(null)
  const [error, setError] = createSignal<unknown>(null)

  const keysQuery = useQuery(() => queries.myKeys())
  const keys = createMemo(() => (keysQuery.isSuccess ? keysQuery.data : []))
  const liveKey = () => keys().find((k) => !k.revoked_at)

  const can = useRouteChecks(
    () => ({
      create: { method: "POST", path: "/user/keys" },
      revoke: liveKey() ? { method: "DELETE", path: `/user/keys/${liveKey()!.id}` } : null,
    }),
    () => !keysQuery.isPending,
  )

  const createMutation = useMutation(() => ({
    mutationFn: (keyName: string) => api.createMyKey(keyName),
    onSuccess: async (key) => {
      setCreated(key)
      setName("")
      setError(null)
      setCreateOpen(false)
      toast.success("API key created")
      await queryClient.invalidateQueries({ queryKey: queryKeys.myKeys() })
    },
    onError: (err) => setError(err),
  }))

  const revokeMutation = useMutation(() => ({
    mutationFn: (keyId: string) => api.revokeMyKey(keyId),
    onSuccess: async (_, keyId) => {
      if (created()?.id === keyId) setCreated(null)
      setError(null)
      toast.success("API key revoked")
      await queryClient.invalidateQueries({ queryKey: queryKeys.myKeys() })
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
      title: "Revoke this API key?",
      description: "Any scripts or tools using this key will immediately fail authentication.",
      confirmLabel: "Revoke key",
      danger: true,
    })
    if (!yes) return
    void revokeMutation.mutate(id)
  }

  return (
    <>
      <PageHead
        eyebrow="/user/keys"
        title="Personal API keys"
        lede={`Keys for scripts that act as you across your ${rootPluralLower}. For narrower scope, create a scoped member key or use a service account.`}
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
                Send it as <code class="text-text">Authorization: Bearer {k().key_prefix}…</code>, just like a sign-in token.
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
              title="No personal keys yet"
              description="Create a key to call the gateway from scripts or CLI tools."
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
              <DialogTitle>New personal key</DialogTitle>
              <DialogDescription>
                Acts with your roles across every {rootLabelLower} you belong to.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <ErrorAlert error={error()} onDismiss={() => setError(null)} />
              <Field name="key_name">
                <FieldLabel>Name</FieldLabel>
                <Input
                  value={name()}
                  onValueChange={setName}
                  maxlength={128}
                  placeholder="local-cli"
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
