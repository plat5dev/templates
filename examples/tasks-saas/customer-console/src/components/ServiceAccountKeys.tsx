import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { createSignal, For, Match, Show, Switch } from "solid-js"
import { api } from "../api/endpoints"
import { queries, queryKeys } from "../api/queries"
import type { CreatedKey } from "../api/types"
import { useRouteChecks } from "../org/routeChecks"
import { ErrorAlert } from "./ErrorAlert"
import { KeyRow } from "./KeyRow"
import { LoadingState, SecretBox } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "./ui/Collapsible"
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
} from "./ui/Dialog"
import { Field, FieldDescription, FieldLabel, Input } from "./ui/Field"
import { confirm, toast } from "./ui/overlays"

type Props = {
  /** The node the service account belongs to. */
  path: string
  serviceAccountId: string
  serviceAccountName: string
  /** Whether the page's route checks allow creating a key. */
  canCreate: boolean
}

/**
 * Collapsible keys manager for a service account. Keys load on expand; revoke
 * route checks run once keys load.
 */
export function ServiceAccountKeys(props: Props) {
  const queryClient = useQueryClient()
  const [open, setOpen] = createSignal(false)
  const [createOpen, setCreateOpen] = createSignal(false)
  const [keyName, setKeyName] = createSignal("")
  const [created, setCreated] = createSignal<CreatedKey | null>(null)
  const [actionError, setActionError] = createSignal<unknown>(null)

  const keysQuery = useQuery(() => ({
    ...queries.serviceAccountKeys(props.path, props.serviceAccountId),
    enabled: open(),
  }))

  const liveKey = () => (keysQuery.isSuccess ? keysQuery.data.find((k) => !k.revoked_at) : undefined)

  const can = useRouteChecks(
    () => ({
      revoke: liveKey()
        ? {
            method: "DELETE" as const,
            path: `${props.path}/service-accounts/${props.serviceAccountId}/keys/${liveKey()!.id}`,
          }
        : null,
    }),
    () => open() && keysQuery.isSuccess,
  )

  const createMutation = useMutation(() => ({
    mutationFn: (name: string) => api.createServiceAccountKey(props.path, props.serviceAccountId, name),
    onSuccess: async (key) => {
      setCreated(key)
      setKeyName("")
      setCreateOpen(false)
      setActionError(null)
      toast.success("Service account key created")
      await queryClient.invalidateQueries({
        queryKey: queryKeys.serviceAccountKeys(props.path, props.serviceAccountId),
      })
    },
    onError: (err) => setActionError(err),
  }))

  const revokeMutation = useMutation(() => ({
    mutationFn: (keyId: string) => api.revokeServiceAccountKey(props.path, props.serviceAccountId, keyId),
    onSuccess: async (_, keyId) => {
      if (created()?.id === keyId) setCreated(null)
      setActionError(null)
      toast.success("Key revoked")
      await queryClient.invalidateQueries({
        queryKey: queryKeys.serviceAccountKeys(props.path, props.serviceAccountId),
      })
    },
    onError: (err) => setActionError(err),
  }))

  async function onRevoke(keyId: string) {
    const yes = await confirm({
      title: "Revoke this service account key?",
      description: "Anything authenticating with this key will stop working immediately.",
      confirmLabel: "Revoke key",
      danger: true,
    })
    if (!yes) return
    void revokeMutation.mutate(keyId)
  }

  function onCreateSubmit(e: SubmitEvent) {
    e.preventDefault()
    void createMutation.mutate(keyName().trim())
  }

  return (
    <Collapsible open={open()} onOpenChange={setOpen} class="border-t border-rule pt-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <CollapsibleTrigger>
          {(state) => (
            <>
              <span class="font-mono text-[0.6875rem]">{state.open ? "▾" : "▸"}</span>
              <span>Keys</span>
              <Show when={keysQuery.isSuccess}>
                <span class="font-mono text-[0.6875rem] text-muted">
                  ({keysQuery.data.filter((k) => !k.revoked_at).length} active)
                </span>
              </Show>
            </>
          )}
        </CollapsibleTrigger>
        <Show when={props.canCreate}>
          <Button
            size="sm"
            onClick={() => {
              setOpen(true)
              setActionError(null)
              setCreateOpen(true)
            }}
          >
            New key
          </Button>
        </Show>
      </div>

      <CollapsiblePanel>
        <div class="mt-3 space-y-3 rounded-lg border border-rule bg-bg p-3">
          <p class="text-xs text-muted">
            Keys carry this service account&apos;s bindings, not yours.
          </p>

          <ErrorAlert error={actionError()} onDismiss={() => setActionError(null)} />
          <Show when={keysQuery.isError}>
            <ErrorAlert error={keysQuery.error} />
          </Show>

          <Show when={created()}>
            {(key) => (
              <SecretBox
                title="Copy now. The key is not shown again."
                value={key().key}
                onDismiss={() => setCreated(null)}
                hint={
                  <>
                    Send as <code class="text-text">Authorization: Bearer {key().key_prefix}…</code>
                  </>
                }
              />
            )}
          </Show>

          <Switch>
            <Match when={keysQuery.isPending}>
              <LoadingState>Loading keys…</LoadingState>
            </Match>
            <Match when={keysQuery.isSuccess}>
              <div class="divide-y divide-rule rounded-lg border border-rule bg-surface">
                <For
                  each={keysQuery.data}
                  fallback={<div class="px-4 py-4 text-xs text-muted">No keys yet.</div>}
                >
                  {(k) => (
                    <KeyRow k={k} onRevoke={can.revoke ? () => void onRevoke(k.id) : undefined} />
                  )}
                </For>
              </div>
            </Match>
          </Switch>
        </div>
      </CollapsiblePanel>

      <Dialog open={createOpen()} onOpenChange={setCreateOpen}>
        <DialogBackdrop />
        <DialogContent>
          <form onSubmit={onCreateSubmit}>
            <DialogHeader>
              <DialogTitle>New key for {props.serviceAccountName}</DialogTitle>
              <DialogDescription>
                The secret is shown once right after creation.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <ErrorAlert error={actionError()} onDismiss={() => setActionError(null)} />
              <Field name="key_name">
                <FieldLabel>Name</FieldLabel>
                <Input
                  value={keyName()}
                  onValueChange={setKeyName}
                  maxlength={128}
                  placeholder="deploy-ci"
                  autofocus
                />
                <FieldDescription>Optional label to help you recognize this key later.</FieldDescription>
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
    </Collapsible>
  )
}
