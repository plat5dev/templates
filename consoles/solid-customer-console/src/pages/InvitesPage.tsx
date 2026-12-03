import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { api } from "../api/endpoints"
import { queries, queryKeys } from "../api/queries"
import { getKind, isRoot, nodePath } from "../api/tree"
import type { CreatedInvite } from "../api/types"
import { inviteAppUrl } from "../auth/session"
import { ErrorAlert } from "../components/ErrorAlert"
import { Icon } from "../components/icons"
import { NodeHead } from "../components/NodeHead"
import { RoleSelect } from "../components/RoleSelect"
import { Badge, EmptyState, LoadingState, SecretBox, Status } from "../components/ui/Badge"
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/Select"
import { useNodeView } from "../org/nodeView"
import { useRouteChecks } from "../org/routeChecks"

const EXPIRES = [
  { value: "1h", label: "1 hour" },
  { value: "1d", label: "1 day" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
]

const USES = [
  { value: "1", label: "Once" },
  { value: "5", label: "5 times" },
  { value: "25", label: "25 times" },
  { value: "unlimited", label: "Unlimited" },
]

/**
 * Invite links to this node. On the org, can also include child project grants.
 * Plat5 sends no email — copy and share the link directly.
 */
export function InvitesPage() {
  const view = useNodeView()
  const queryClient = useQueryClient()

  const root = () => isRoot(view().kind)
  const childKind = () => getKind(view().kind).child
  const childMeta = () => {
    const ck = childKind()
    return ck ? getKind(ck) : null
  }

  const [createOpen, setCreateOpen] = createSignal(false)
  const [email, setEmail] = createSignal("")
  const [role, setRole] = createSignal("")
  const [grants, setGrants] = createSignal<Record<string, string>>({})
  const [expiresIn, setExpiresIn] = createSignal("7d")
  const [maxUses, setMaxUses] = createSignal("1")
  const [created, setCreated] = createSignal<CreatedInvite | null>(null)
  const [error, setError] = createSignal<unknown>(null)

  const invitesQuery = useQuery(() => queries.invites(view().path))
  const invites = createMemo(() => (invitesQuery.isSuccess ? invitesQuery.data : []))
  const active = () => invites().find((inv) => inv.status === "active")

  const can = useRouteChecks(
    () => ({
      create: { method: "POST", path: `${view().path}/invites` },
      revoke: active() ? { method: "DELETE", path: `${view().path}/invites/${active()!.id}` } : null,
      roles: { method: "GET", path: `${view().path}/roles` },
    }),
    () => !invitesQuery.isPending,
  )
  const creatable = () => can.create

  const rolesQuery = useQuery(() => ({
    ...queries.roles(view().path),
    enabled: can.create && can.roles,
  }))
  const roles = createMemo(() => (rolesQuery.isSuccess ? rolesQuery.data.roles : []))
  const externalAuthorizer = () => !can.roles || (rolesQuery.isSuccess && roles().length === 0)

  const childrenQuery = useQuery(() => ({
    ...queries.children(view().path, childMeta()?.collection ?? "projects", false),
    enabled: creatable() && root() && childMeta() !== null && !externalAuthorizer(),
  }))
  const children = createMemo(() => (childrenQuery.isSuccess ? childrenQuery.data : []))

  const firstChildPath = () => (children()[0] ? nodePath(children()[0]!) : null)
  const childRolesQuery = useQuery(() => ({
    ...queries.roles(firstChildPath() ?? ""),
    enabled: creatable() && root() && firstChildPath() !== null && !externalAuthorizer(),
  }))
  const childRoles = createMemo(() => (childRolesQuery.isSuccess ? childRolesQuery.data.roles : []))

  const createMutation = useMutation(() => ({
    mutationFn: () => {
      const granted = externalAuthorizer()
        ? []
        : Object.entries(grants())
            .filter(([, r]) => r)
            .map(([node_id, r]) => ({ node_id, role: r }))
      const uses = maxUses() === "unlimited" ? null : Number(maxUses())
      const trimmedEmail = email().trim()
      return api.createInvite(view().path, {
        ...(trimmedEmail ? { email: trimmedEmail } : {}),
        ...(externalAuthorizer() || !role() ? {} : { role: role() }),
        max_uses: uses,
        expires_in: expiresIn(),
        ...(granted.length > 0 ? { grants: granted } : {}),
      })
    },
    onSuccess: async (invite) => {
      setCreated(invite)
      setEmail("")
      setGrants({})
      setRole("")
      setError(null)
      setCreateOpen(false)
      try {
        await navigator.clipboard.writeText(inviteAppUrl(invite.token))
        toast.success("Invite link created and copied")
      } catch {
        toast.success("Invite link created")
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.invites(view().path) })
    },
    onError: (err) => setError(err),
  }))

  const revokeMutation = useMutation(() => ({
    mutationFn: (id: string) => api.revokeInvite(view().path, id),
    onSuccess: async (_, id) => {
      if (created()?.id === id) setCreated(null)
      setError(null)
      toast.success("Invite revoked")
      await queryClient.invalidateQueries({ queryKey: queryKeys.invites(view().path) })
    },
    onError: (err) => setError(err),
  }))

  const hasGrant = () => Object.values(grants()).some(Boolean)

  function onCreate(e: SubmitEvent) {
    e.preventDefault()
    if (!externalAuthorizer() && !role() && !hasGrant()) return
    setError(null)
    void createMutation.mutate()
  }

  async function onRevoke(id: string) {
    const yes = await confirm({
      title: "Revoke this invite?",
      description: "Anyone trying to redeem this link will be refused.",
      confirmLabel: "Revoke",
      danger: true,
    })
    if (!yes) return
    void revokeMutation.mutate(id)
  }

  const childName = (id: string) => children().find((p) => p.id === id)?.display_name ?? id

  return (
    <>
      <NodeHead
        title="Invites"
        section="invites"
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
              Create invite
            </Button>
          </Show>
        }
      />

      <ErrorAlert error={error()} onDismiss={() => setError(null)} />
      <Show when={invitesQuery.isError}>
        <ErrorAlert error={invitesQuery.error} />
      </Show>

      <Show when={created()}>
        {(inv) => (
          <SecretBox
            title="Invite link ready. It is shown once."
            value={inviteAppUrl(inv().token)}
            secondaryLabel="Token"
            secondaryValue={inv().token}
            onDismiss={() => setCreated(null)}
            hint={<>Expires {new Date(inv().expires_at).toLocaleString()} · Share directly; Plat5 sends no email.</>}
          />
        )}
      </Show>

      <Show when={!invitesQuery.isError}>
        <Switch>
          <Match when={invitesQuery.isPending}>
            <LoadingState />
          </Match>
          <Match when={invites().length === 0}>
            <div class="rounded-xl border border-rule bg-surface">
              <EmptyState
                title="No invites yet"
                description={`Create an invite link to bring people into ${view().name}.`}
                action={
                  <Show when={creatable()}>
                    <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                      Create invite
                    </Button>
                  </Show>
                }
              />
            </div>
          </Match>
          <Match when={invites().length > 0}>
            <div class="overflow-x-auto rounded-xl border border-rule bg-surface">
              <table class="w-full border-collapse text-sm">
                <thead>
                  <tr class="border-b border-rule text-left font-mono text-[0.71875rem] font-medium text-muted">
                    <th class="px-4 py-2.5 font-medium">token</th>
                    <th class="px-4 py-2.5 font-medium">role</th>
                    <th class="px-4 py-2.5 font-medium">status</th>
                    <th class="px-4 py-2.5 font-medium">uses</th>
                    <th class="px-4 py-2.5 font-medium">expires</th>
                    <th class="px-4 py-2.5 text-right font-medium" />
                  </tr>
                </thead>
                <tbody class="divide-y divide-rule">
                  <For each={invites()}>
                    {(inv) => (
                      <tr>
                        <td class="px-4 py-3 font-mono text-xs text-text">
                          {inv.token_prefix}…
                          <Show when={inv.email}>
                            <div class="mt-0.5 font-sans text-xs text-text-2">For {inv.email}</div>
                          </Show>
                          <Show when={inv.grants.length > 0}>
                            <div class="mt-0.5 font-sans text-xs text-muted">
                              + {inv.grants.map((g) => `${g.role} on ${childName(g.node_id)}`).join(", ")}
                            </div>
                          </Show>
                        </td>
                        <td class="px-4 py-3 whitespace-nowrap">
                          <Show when={inv.role} fallback={<Badge variant="muted">—</Badge>}>
                            {(r) => <Badge>{r()}</Badge>}
                          </Show>
                        </td>
                        <td class="px-4 py-3 whitespace-nowrap">
                          <Status value={inv.status} />
                        </td>
                        <td class="px-4 py-3 font-mono text-xs text-text-2 tabular-nums whitespace-nowrap">
                          {inv.use_count} / {inv.max_uses === null ? "∞" : inv.max_uses}
                        </td>
                        <td class="px-4 py-3 text-xs text-muted whitespace-nowrap">
                          {new Date(inv.expires_at).toLocaleString()}
                        </td>
                        <td class="px-4 py-3 text-right whitespace-nowrap">
                          <Show when={inv.status === "active" && can.revoke}>
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={revokeMutation.isPending}
                              onClick={() => void onRevoke(inv.id)}
                            >
                              Revoke
                            </Button>
                          </Show>
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
          </Match>
        </Switch>
      </Show>

      <Dialog open={createOpen()} onOpenChange={setCreateOpen}>
        <DialogBackdrop />
        <DialogContent>
          <form onSubmit={onCreate}>
            <DialogHeader>
              <DialogTitle>New invite link</DialogTitle>
              <DialogDescription>
                Whoever redeems this link joins {view().name}.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <ErrorAlert error={error()} onDismiss={() => setError(null)} />

              <Field name="invite_email">
                <FieldLabel>Email (optional)</FieldLabel>
                <Input
                  type="email"
                  value={email()}
                  onValueChange={setEmail}
                  placeholder="alice@example.com"
                />
                <FieldDescription>
                  When set, only a signed-in user with this verified email can redeem the invite.
                </FieldDescription>
              </Field>

              <Show when={!externalAuthorizer()}>
                <Field name="invite_role">
                  <FieldLabel>Role</FieldLabel>
                  <RoleSelect
                    roles={roles()}
                    allowEmpty
                    emptyLabel={childMeta() ? `No root role (${childMeta()!.label.toLowerCase()} grants only)` : "No root role"}
                    value={role()}
                    onChange={setRole}
                  />
                </Field>
              </Show>

              <Show when={!externalAuthorizer() && root() && childMeta() && children().length > 0}>
                <div class="space-y-2">
                  <div class="text-xs font-medium text-text">
                    Also grant on {childMeta()!.plural.toLowerCase()}
                  </div>
                  <div class="divide-y divide-rule rounded-lg border border-rule bg-bg">
                    <For each={children()}>
                      {(p) => (
                        <div class="flex items-center justify-between gap-3 px-3 py-2">
                          <span class="truncate text-xs text-text">{p.display_name}</span>
                          <RoleSelect
                            size="sm"
                            roles={childRoles()}
                            allowEmpty
                            emptyLabel="No role"
                            ariaLabel={`Role on ${p.display_name}`}
                            value={grants()[p.id] ?? ""}
                            onChange={(next) => setGrants((prev) => ({ ...prev, [p.id]: next }))}
                          />
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              </Show>

              <div class="grid gap-4 sm:grid-cols-2">
                <Field name="invite_uses">
                  <FieldLabel>Uses</FieldLabel>
                  <Select
                    items={USES}
                    value={maxUses()}
                    onValueChange={(next) => next && setMaxUses(next)}
                  >
                    <SelectTrigger aria-label="Uses">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <For each={USES}>{(opt) => <SelectItem value={opt.value}>{opt.label}</SelectItem>}</For>
                    </SelectContent>
                  </Select>
                  <FieldDescription>Each redeem that grants a role counts as one use.</FieldDescription>
                </Field>

                <Field name="invite_expires">
                  <FieldLabel>Expires</FieldLabel>
                  <Select
                    items={EXPIRES}
                    value={expiresIn()}
                    onValueChange={(next) => next && setExpiresIn(next)}
                  >
                    <SelectTrigger aria-label="Expires">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <For each={EXPIRES}>
                        {(opt) => <SelectItem value={opt.value}>{opt.label}</SelectItem>}
                      </For>
                    </SelectContent>
                  </Select>
                </Field>
              </div>
            </DialogBody>
            <DialogFooter>
              <DialogClose>Cancel</DialogClose>
              <Button type="submit" variant="primary" disabled={createMutation.isPending || (!externalAuthorizer() && !role() && !hasGrant())}>
                {createMutation.isPending ? "Creating…" : "Create invite link"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
