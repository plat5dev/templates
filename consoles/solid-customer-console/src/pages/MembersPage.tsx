import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { Link } from "@tanstack/solid-router"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { api } from "../api/endpoints"
import { queries, queryKeys } from "../api/queries"
import type { Member } from "../api/types"
import { ErrorAlert } from "../components/ErrorAlert"
import { Icon } from "../components/icons"
import { initials } from "../components/initials"
import { memberName } from "../components/names"
import { NodeHead } from "../components/NodeHead"
import { RoleSelect } from "../components/RoleSelect"
import { Avatar, Badge, EmptyState, LoadingState, TextLink } from "../components/ui/Badge"
import { Button, buttonClass } from "../components/ui/Button"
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
import { config } from "../config"
import { useNodeView } from "../org/nodeView"
import { useRouteChecks } from "../org/routeChecks"

/** Everyone who can reach the org: people, guests, and service accounts. */
export function MembersPage() {
  const org = useNodeView()
  const queryClient = useQueryClient()

  const [search, setSearch] = createSignal("")
  const [addOpen, setAddOpen] = createSignal(false)
  const [subject, setSubject] = createSignal("")
  const [role, setRole] = createSignal("")
  const [error, setError] = createSignal<unknown>(null)

  const membersQuery = useQuery(() => queries.members(org().path))
  const members = createMemo(() => (membersQuery.isSuccess ? membersQuery.data : []))

  const other = () =>
    members().find((m) => m.principal === "person" && m.id !== org().membership.member_id)

  const can = useRouteChecks(
    () => ({
      add: { method: "POST", path: `${org().path}/members` },
      remove: other() ? { method: "DELETE", path: `${org().path}/members/${other()!.id}` } : null,
      roles: { method: "GET", path: `${org().path}/roles` },
      leave: { method: "DELETE", path: `${org().path}/membership` },
      serviceAccounts: { method: "GET", path: `${org().path}/service-accounts` },
      access: { method: "GET", path: `${org().path}/bindings` },
      invites: { method: "GET", path: `${org().path}/invites` },
    }),
    () => !membersQuery.isPending,
  )

  const rolesQuery = useQuery(() => ({
    ...queries.roles(org().path),
    enabled: can.add && can.roles,
  }))
  const roles = createMemo(() => (rolesQuery.isSuccess ? rolesQuery.data.roles : []))
  const externalAuthorizer = () => rolesQuery.isSuccess && roles().length === 0

  const addMutation = useMutation(() => ({
    mutationFn: (vars: { subject: string; role?: string }) =>
      api.addMember(org().path, { issuer: config.authIssuer, subject: vars.subject }, vars.role),
    onSuccess: async () => {
      setSubject("")
      setRole("")
      setError(null)
      setAddOpen(false)
      toast.success("Member added")
      await queryClient.invalidateQueries({ queryKey: queryKeys.members(org().path) })
    },
    onError: (err) => setError(err),
  }))

  const removeMutation = useMutation(() => ({
    mutationFn: (memberId: string) => api.removeMember(org().path, memberId),
    onSuccess: async () => {
      setError(null)
      toast.success("Member removed")
      await queryClient.invalidateQueries({ queryKey: queryKeys.members(org().path) })
    },
    onError: (err) => setError(err),
  }))

  function onAdd(e: SubmitEvent) {
    e.preventDefault()
    if (!subject().trim() || (!externalAuthorizer() && !role())) return
    setError(null)
    void addMutation.mutate({ subject: subject().trim(), role: externalAuthorizer() ? undefined : role() })
  }

  async function onRemove(m: Member) {
    const yes = await confirm({
      title: `Remove ${memberName(m)}?`,
      description: `They will lose all roles across ${org().name}.`,
      confirmLabel: "Remove member",
      danger: true,
    })
    if (!yes) return
    void removeMutation.mutate(m.id)
  }

  const filtered = createMemo(() => {
    const q = search().trim().toLowerCase()
    if (!q) return members()
    return members().filter(
      (m) => memberName(m).toLowerCase().includes(q) || m.id.toLowerCase().includes(q),
    )
  })

  return (
    <>
      <NodeHead
        title="Members"
        section="members"
        actions={
          <Show when={can.add}>
            <Button
              variant="primary"
              onClick={() => {
                setError(null)
                setAddOpen(true)
              }}
            >
              <Icon name="plus" class="h-3.5 w-3.5" />
              Add member
            </Button>
          </Show>
        }
      />

      <ErrorAlert error={error()} onDismiss={() => setError(null)} />
      <Show when={membersQuery.isError}>
        <ErrorAlert error={membersQuery.error} />
      </Show>

      <Show when={!membersQuery.isError}>
        <div class="space-y-4">
          <Show when={members().length > 5}>
            <div class="max-w-xs">
              <Input
                type="search"
                size="sm"
                value={search()}
                onValueChange={setSearch}
                placeholder="Filter members…"
                aria-label="Filter members"
              />
            </div>
          </Show>

          <Switch>
            <Match when={membersQuery.isPending}>
              <LoadingState />
            </Match>
            <Match when={filtered().length === 0}>
              <div class="rounded-xl border border-rule bg-surface">
                <EmptyState
                  title={search().trim() ? "No matching members" : "No members found"}
                />
              </div>
            </Match>
            <Match when={filtered().length > 0}>
              <div class="overflow-x-auto rounded-xl border border-rule bg-surface">
                <table class="w-full border-collapse text-sm">
                  <thead>
                    <tr class="border-b border-rule text-left font-mono text-[0.71875rem] font-medium text-muted">
                      <th class="px-4 py-2.5 font-medium">member</th>
                      <th class="px-4 py-2.5 font-medium">type</th>
                      <th class="px-4 py-2.5 text-right font-medium" />
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-rule">
                    <For each={filtered()}>
                      {(m) => {
                        const bot = m.principal === "service_account"
                        const me = m.id === org().membership.member_id
                        return (
                          <tr>
                            <td class="px-4 py-3">
                              <div class="flex items-center gap-3">
                                <Avatar text={bot ? "SA" : initials(memberName(m))} square={bot} />
                                <div class="min-w-0">
                                  <div class="flex flex-wrap items-center gap-2 font-medium text-text">
                                    <span class="truncate">{memberName(m)}</span>
                                    <Show when={me}>
                                      <Badge variant="muted">you</Badge>
                                    </Show>
                                  </div>
                                  <div class="truncate font-mono text-xs text-muted">{m.id}</div>
                                </div>
                              </div>
                            </td>
                            <td class="px-4 py-3 whitespace-nowrap">
                              <Switch fallback={<Badge>Member</Badge>}>
                                <Match when={bot}>
                                  <Badge variant="muted">Service account</Badge>
                                </Match>
                                <Match when={m.guest}>
                                  <Badge variant="accent">Guest</Badge>
                                </Match>
                              </Switch>
                            </td>
                            <td class="px-4 py-3 text-right whitespace-nowrap">
                              <Switch>
                                <Match when={me && can.leave}>
                                  <Link
                                    to={`${org().path}/settings` as never}
                                    class={buttonClass("ghost", "sm")}
                                  >
                                    Leave
                                  </Link>
                                </Match>
                                <Match when={bot && can.serviceAccounts}>
                                  <Link
                                    to={`${org().path}/service-accounts` as never}
                                    class={buttonClass("ghost", "sm")}
                                  >
                                    Service accounts
                                  </Link>
                                </Match>
                                <Match when={!me && !bot && can.remove}>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={removeMutation.isPending}
                                    onClick={() => void onRemove(m)}
                                  >
                                    Remove
                                  </Button>
                                </Match>
                              </Switch>
                            </td>
                          </tr>
                        )
                      }}
                    </For>
                  </tbody>
                </table>
              </div>
            </Match>
          </Switch>

          <p class="text-xs text-muted">
            Roles are managed on{" "}
            <TextLink allowed={can.access} to={`${org().path}/bindings`}>
              Access
            </TextLink>
            . A guest holds roles only below the organization, on projects. To invite people by link, use{" "}
            <TextLink allowed={can.invites} to={`${org().path}/invites`}>
              Invites
            </TextLink>
            .
          </p>
        </div>
      </Show>

      <Dialog open={addOpen()} onOpenChange={setAddOpen}>
        <DialogBackdrop />
        <DialogContent>
          <form onSubmit={onAdd}>
            <DialogHeader>
              <DialogTitle>Add a person</DialogTitle>
              <DialogDescription>
                Add someone directly by their IdP subject on this app&apos;s issuer.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <ErrorAlert error={error()} onDismiss={() => setError(null)} />
              <Field name="member_subject">
                <FieldLabel>IdP subject</FieldLabel>
                <Input
                  mono
                  value={subject()}
                  onValueChange={setSubject}
                  required
                  placeholder="from their Profile page"
                  autofocus
                />
                <FieldDescription>They become a member immediately.</FieldDescription>
              </Field>
              <Show when={!externalAuthorizer()}>
                <Field name="member_role">
                  <FieldLabel>Role</FieldLabel>
                  <RoleSelect
                    roles={roles()}
                    value={role()}
                    onChange={setRole}
                  />
                </Field>
              </Show>
            </DialogBody>
            <DialogFooter>
              <DialogClose>Cancel</DialogClose>
              <Button
                type="submit"
                variant="primary"
                disabled={addMutation.isPending || !subject().trim() || (!externalAuthorizer() && !role())}
              >
                {addMutation.isPending ? "Adding…" : "Add member"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
