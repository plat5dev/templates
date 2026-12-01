import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { api } from "../api/endpoints"
import { queries, queryKeys } from "../api/queries"
import { getKind } from "../api/tree"
import type { Binding } from "../api/types"
import { ErrorAlert } from "../components/ErrorAlert"
import { Icon } from "../components/icons"
import { initials } from "../components/initials"
import { memberName } from "../components/names"
import { NodeHead } from "../components/NodeHead"
import { RoleSelect } from "../components/RoleSelect"
import { Avatar, Badge, EmptyState, LoadingState, TextLink } from "../components/ui/Badge"
import { Button } from "../components/ui/Button"
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "../components/ui/Combobox"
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
import { Tabs, TabsList, TabsPanel, TabsTab } from "../components/ui/Tabs"
import { useNodeView, useNodeViews, useRootView } from "../org/nodeView"
import { useRouteChecks } from "../org/routeChecks"
import { useMembers } from "../org/useMembers"

/**
 * Who has access here: Direct roles given on this node (editable) and Inherited roles
 * given on ancestor nodes.
 */
export function BindingsPage() {
  const view = useNodeView()
  const views = useNodeViews()
  const root = useRootView()
  const queryClient = useQueryClient()

  const [tab, setTab] = createSignal<"direct" | "inherited">("direct")
  const [addOpen, setAddOpen] = createSignal(false)
  const [memberId, setMemberId] = createSignal("")
  const [role, setRole] = createSignal("")
  const [busyId, setBusyId] = createSignal<string | null>(null)
  const [error, setError] = createSignal<unknown>(null)

  const givesRoles = () => getKind(view().kind).bindings
  const invitesAt = () => (getKind(view().kind).invites ? view() : root())

  const bindingsQuery = useQuery(() => queries.bindings(view().path))
  const bindings = createMemo(() => (bindingsQuery.isSuccess ? bindingsQuery.data : []))
  const direct = createMemo(() => bindings().filter((b) => !b.inherited))
  const inherited = createMemo(() => bindings().filter((b) => b.inherited))
  const firstOwn = () => direct()[0]

  const bindingMembers = useMembers(
    () => root().path,
    () => bindings().map((b) => b.member_id),
  )

  function bindingLabel(b: Binding): string {
    if (b.group_id !== null) return b.group_id
    if (b.member_id !== null) {
      const m = bindingMembers().get(b.member_id)
      return m ? memberName(m) : b.member_id
    }
    return ""
  }

  const can = useRouteChecks<
    "add" | "change" | "remove" | "roles" | "members" | "serviceAccounts" | "invites" | `above:${number}`
  >(
    () => ({
      add: givesRoles() ? { method: "POST", path: `${view().path}/bindings` } : null,
      change: firstOwn() ? { method: "PATCH", path: `${view().path}/bindings/${firstOwn()!.id}` } : null,
      remove: firstOwn() ? { method: "DELETE", path: `${view().path}/bindings/${firstOwn()!.id}` } : null,
      roles: { method: "GET", path: `${view().path}/roles` },
      members: givesRoles() ? { method: "GET", path: `${root().path}/members` } : null,
      ...Object.fromEntries(
        views()
          .slice(0, -1)
          .map((v, i) => [`above:${i}`, { method: "GET", path: `${v.path}/bindings` } as const]),
      ),
      serviceAccounts: !givesRoles() ? { method: "GET", path: `${view().path}/service-accounts` } : null,
      invites: givesRoles() ? { method: "GET", path: `${invitesAt().path}/invites` } : null,
    }),
    () => !bindingsQuery.isPending,
  )

  const rolesQuery = useQuery(() => ({
    ...queries.roles(view().path),
    enabled: can.roles && (can.add || can.change),
  }))
  const roles = createMemo(() => (rolesQuery.isSuccess ? rolesQuery.data.roles : []))

  const membersQuery = useQuery(() => ({
    ...queries.members(root().path),
    enabled: can.add && can.members,
  }))
  const memberItems = createMemo(() => {
    if (!membersQuery.isSuccess) return []
    return membersQuery.data
      .filter((m) => m.status === "active")
      .map((m) => ({
        value: m.id,
        label: `${memberName(m)}${m.id === view().membership?.member_id ? " (you)" : ""}`,
        type: m.type,
      }))
  })

  const addMutation = useMutation(() => ({
    mutationFn: (vars: { memberId: string; role: string }) =>
      api.createBinding(view().path, vars.memberId, vars.role),
    onSuccess: async () => {
      setMemberId("")
      setRole("")
      setError(null)
      setAddOpen(false)
      toast.success("Role granted")
      await queryClient.invalidateQueries({ queryKey: queryKeys.bindings(view().path) })
    },
    onError: (err) => setError(err),
  }))

  const updateMutation = useMutation(() => ({
    mutationFn: (vars: { id: string; role: string }) => api.updateBinding(view().path, vars.id, vars.role),
    onSuccess: async () => {
      setBusyId(null)
      setError(null)
      toast.success("Role updated")
      await queryClient.invalidateQueries({ queryKey: queryKeys.bindings(view().path) })
    },
    onError: (err) => {
      setBusyId(null)
      setError(err)
    },
  }))

  const removeMutation = useMutation(() => ({
    mutationFn: (id: string) => api.deleteBinding(view().path, id),
    onSuccess: async () => {
      setBusyId(null)
      setError(null)
      toast.success("Role removed")
      await queryClient.invalidateQueries({ queryKey: queryKeys.bindings(view().path) })
    },
    onError: (err) => {
      setBusyId(null)
      setError(err)
    },
  }))

  function onAdd(e: SubmitEvent) {
    e.preventDefault()
    if (!memberId().trim() || !role()) return
    setError(null)
    void addMutation.mutate({ memberId: memberId().trim(), role: role() })
  }

  async function onRemove(b: Binding) {
    const who = b.member_id === view().membership?.member_id ? "your" : `${bindingLabel(b)}'s`
    const yes = await confirm({
      title: `Remove ${who} ${b.role} role?`,
      description: `They keep their membership in ${root().name} but lose this role's permissions.`,
      confirmLabel: "Remove role",
      danger: true,
    })
    if (!yes) return
    setBusyId(b.id)
    setError(null)
    void removeMutation.mutate(b.id)
  }

  function inheritedFrom(b: Binding) {
    const list = views()
    const i = list.findIndex((v) => v.node?.id === b.node_id)
    if (i < 0) return <span class="text-muted">an ancestor</span>
    return (
      <TextLink allowed={can[`above:${i}`]} to={`${list[i]!.path}/bindings`}>
        {list[i]!.name}
      </TextLink>
    )
  }

  function BindingsTable(tableProps: { list: Binding[]; here: boolean; emptyTitle: string; emptyDesc?: string }) {
    return (
      <Show
        when={tableProps.list.length > 0}
        fallback={
          <div class="rounded-xl border border-rule bg-surface">
            <EmptyState title={tableProps.emptyTitle} description={tableProps.emptyDesc} />
          </div>
        }
      >
        <div class="overflow-x-auto rounded-xl border border-rule bg-surface">
          <table class="w-full border-collapse text-sm">
            <thead>
              <tr class="border-b border-rule text-left font-mono text-[0.71875rem] font-medium text-muted">
                <th class="px-4 py-2.5 font-medium">member</th>
                <th class="px-4 py-2.5 font-medium">role</th>
                <Show when={!tableProps.here}>
                  <th class="px-4 py-2.5 font-medium">from</th>
                </Show>
                <Show when={tableProps.here}>
                  <th class="px-4 py-2.5 text-right font-medium" />
                </Show>
              </tr>
            </thead>
            <tbody class="divide-y divide-rule">
              <For each={tableProps.list}>
                {(b) => {
                  const grp = b.group_id !== null
                  const resolved = () => (b.member_id !== null ? bindingMembers().get(b.member_id) : undefined)
                  const bot = () => resolved()?.type === "service_account"
                  const label = () => bindingLabel(b)
                  const mine = b.member_id !== null && b.member_id === view().membership?.member_id
                  const subjectId = b.member_id ?? b.group_id ?? ""
                  return (
                    <tr>
                      <td class="px-4 py-3">
                        <div class="flex items-center gap-3">
                          <Avatar text={bot() ? "SA" : grp ? "GR" : initials(label())} square={bot() || grp} />
                          <div class="min-w-0">
                            <div class="flex flex-wrap items-center gap-2 font-medium text-text">
                              <span class="truncate">{label()}</span>
                              <Show when={mine}>
                                <Badge variant="muted">you</Badge>
                              </Show>
                            </div>
                            <div class="truncate font-mono text-xs text-muted">
                              {bot() ? "service account · " : grp ? "group · " : ""}
                              {subjectId}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td class="px-4 py-3 whitespace-nowrap">
                        <Show
                          when={tableProps.here && can.change}
                          fallback={<Badge>{b.role}</Badge>}
                        >
                          <RoleSelect
                            size="sm"
                            roles={roles()}
                            ariaLabel={`Role of ${label()}`}
                            value={b.role}
                            disabled={busyId() === b.id}
                            onChange={(next) => {
                              if (next !== b.role) {
                                setBusyId(b.id)
                                setError(null)
                                void updateMutation.mutate({ id: b.id, role: next })
                              }
                            }}
                          />
                        </Show>
                      </td>
                      <Show when={!tableProps.here}>
                        <td class="px-4 py-3 text-sm">{inheritedFrom(b)}</td>
                      </Show>
                      <Show when={tableProps.here}>
                        <td class="px-4 py-3 text-right whitespace-nowrap">
                          <Show when={can.remove}>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busyId() === b.id}
                              onClick={() => void onRemove(b)}
                            >
                              Remove
                            </Button>
                          </Show>
                        </td>
                      </Show>
                    </tr>
                  )
                }}
              </For>
            </tbody>
          </table>
        </div>
      </Show>
    )
  }

  return (
    <>
      <NodeHead
        title="Access"
        section="bindings"
        lede={
          <>
            Who has a role on <strong class="font-medium text-text">{view().name}</strong>, here or inherited from above.
          </>
        }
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
              Give role
            </Button>
          </Show>
        }
      />

      <ErrorAlert error={error()} onDismiss={() => setError(null)} />
      <Show when={bindingsQuery.isError}>
        <ErrorAlert error={bindingsQuery.error} />
      </Show>

      <Show when={!bindingsQuery.isError}>
        <Switch>
          <Match when={bindingsQuery.isPending}>
            <LoadingState />
          </Match>
          <Match when={bindingsQuery.isSuccess}>
            <div class="space-y-4">
              <Show
                when={views().length > 1}
                fallback={
                  <BindingsTable
                    list={direct()}
                    here
                    emptyTitle="No direct roles yet"
                    emptyDesc={`Give someone a role on ${view().name} to grant them access.`}
                  />
                }
              >
                <Tabs value={tab()} onValueChange={(v) => v && setTab(v as "direct" | "inherited")}>
                  <TabsList aria-label="Role bindings">
                    <TabsTab value="direct">
                      Direct
                      <Badge variant="muted">{direct().length}</Badge>
                    </TabsTab>
                    <TabsTab value="inherited">
                      Inherited
                      <Badge variant="muted">{inherited().length}</Badge>
                    </TabsTab>
                  </TabsList>

                  <TabsPanel value="direct">
                    <BindingsTable
                      list={direct()}
                      here
                      emptyTitle={`No roles bound directly on ${view().name}`}
                      emptyDesc={`Everyone with access reaches ${view().name} through roles inherited from above.`}
                    />
                  </TabsPanel>

                  <TabsPanel value="inherited">
                    <div class="space-y-3">
                      <p class="text-xs text-muted">
                        Roles given above {view().name} apply here too. Change them where they sit.
                      </p>
                      <BindingsTable list={inherited()} here={false} emptyTitle="No inherited roles" />
                    </div>
                  </TabsPanel>
                </Tabs>
              </Show>

              <p class="text-xs text-muted">
                <Show
                  when={givesRoles()}
                  fallback={
                    <>
                      People reach {view().name} through roles above it. A{" "}
                      <TextLink allowed={can.serviceAccounts} to={`${view().path}/service-accounts`}>
                        service account
                      </TextLink>{" "}
                      gets its role here when it&apos;s created.
                    </>
                  }
                >
                  New people join by{" "}
                  <TextLink allowed={can.invites} to={`${invitesAt().path}/invites`}>
                    {invitesAt().path === view().path ? "invite" : `invite to ${root().name}`}
                  </TextLink>
                  .
                </Show>
              </p>
            </div>
          </Match>
        </Switch>
      </Show>

      <Dialog open={addOpen()} onOpenChange={setAddOpen}>
        <DialogBackdrop />
        <DialogContent>
          <form onSubmit={onAdd}>
            <DialogHeader>
              <DialogTitle>Give a role on {view().name}</DialogTitle>
              <DialogDescription>
                Grant a role to someone already in {root().name}, or one of its service accounts.
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <ErrorAlert error={error()} onDismiss={() => setError(null)} />
              <Field name="binding_member">
                <FieldLabel>Member</FieldLabel>
                <Show
                  when={membersQuery.isSuccess}
                  fallback={
                    <Input
                      mono
                      value={memberId()}
                      onValueChange={setMemberId}
                      required
                      placeholder="member id"
                      autofocus
                    />
                  }
                >
                  <Combobox
                    items={memberItems()}
                    value={memberId() || null}
                    onValueChange={(next) => setMemberId(next ?? "")}
                  >
                    <div class="flex items-center gap-1.5">
                      <ComboboxInput placeholder="Search members…" />
                      <ComboboxTrigger aria-label="Show members">
                        <Icon name="chevronDown" class="h-3.5 w-3.5" />
                      </ComboboxTrigger>
                    </div>
                    <ComboboxContent>
                      <ComboboxEmpty>No matching members.</ComboboxEmpty>
                      <ComboboxList>
                        <For each={memberItems()}>
                          {(m) => (
                            <ComboboxItem value={m.value} label={m.label}>
                              <div class="min-w-0">
                                <div class="truncate text-text">{m.label}</div>
                                <div class="truncate font-mono text-[0.6875rem] text-muted">{m.value}</div>
                              </div>
                            </ComboboxItem>
                          )}
                        </For>
                      </ComboboxList>
                    </ComboboxContent>
                  </Combobox>
                </Show>
              </Field>
              <Field name="binding_role">
                <FieldLabel>Role</FieldLabel>
                <RoleSelect roles={roles()} value={role()} onChange={setRole} />
                <FieldDescription>
                  Anyone who can give roles here can assign any bindable role, even with more permissions than their own.
                </FieldDescription>
              </Field>
            </DialogBody>
            <DialogFooter>
              <DialogClose>Cancel</DialogClose>
              <Button
                type="submit"
                variant="primary"
                disabled={addMutation.isPending || !memberId().trim() || !role()}
              >
                {addMutation.isPending ? "Adding…" : "Give role"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
