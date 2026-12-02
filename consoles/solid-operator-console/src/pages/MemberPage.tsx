import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { Link, useParams } from "@tanstack/solid-router"
import { createSignal, For, Match, Show, Switch } from "solid-js"
import { api, ApiError, hasCode, path } from "../api/client"
import { writable, type Member } from "../api/identity"
import { HAS_AUTHORIZER, MANAGES_ROLES } from "../api/kinds"
import { queries, queryKeys } from "../api/queries"
import { ErrorAlert } from "../components/ErrorAlert"
import { KeysTable } from "../components/KeysTable"
import { NodeCrumbs } from "../components/NodeCrumbs"
import {
  Card,
  CardBody,
  CardHead,
  Chip,
  DetailList,
  DetailRow,
  EmptyState,
  Id,
  LoadingState,
  PageHead,
  Status,
} from "../components/ui/Badge"
import { Button } from "../components/ui/Button"
import { confirm, toast } from "../components/ui/overlays"

/** A member of a tree, by its root: who it is, what it holds at the root, and removal while writable. */
export function MemberPage() {
  const params = useParams({ strict: false }) as () => { nodeId?: string; memberId?: string }
  const nodeId = () => params().nodeId ?? ""
  const memberId = () => params().memberId ?? ""
  const queryClient = useQueryClient()

  const rootQuery = useQuery(() => queries.node(nodeId()))
  const memberQuery = useQuery(() => queries.member(nodeId(), memberId()))
  const [error, setError] = createSignal<unknown>(null)

  const statusMutation = useMutation(() => ({
    mutationFn: (status: "active" | "suspended") =>
      api<Member>("PATCH", path`/services/identity/nodes/${nodeId()}/members/${memberId()}/status`, { status }),
    onSuccess: async (updated) => {
      queryClient.setQueryData(queryKeys.member(nodeId(), memberId()), updated)
      setError(null)
      toast.success(updated.status === "suspended" ? "Member suspended" : "Member reactivated")
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.members(nodeId()) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.membersSample(nodeId()) }),
      ])
    },
    onError: (err) => {
      if (hasCode(err, "NODE_PURGED")) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.node(nodeId()) })
      }
      setError(err)
    },
  }))

  const removeMutation = useMutation(() => ({
    mutationFn: () => api("DELETE", path`/services/identity/nodes/${nodeId()}/members/${memberId()}`),
    onSuccess: async () => {
      setError(null)
      toast.success("Member removed")
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.member(nodeId(), memberId()) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.members(nodeId()) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.membersSample(nodeId()) }),
      ])
    },
    onError: (err) => {
      if (hasCode(err, "NODE_PURGED")) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.node(nodeId()) })
      }
      setError(err)
    },
  }))

  async function onRemove() {
    const yes = await confirm({
      title: "Remove this member from the tree?",
      description: "All of their bindings in this tree will be deleted. Removal is final.",
      confirmLabel: "Remove member",
      danger: true,
    })
    if (!yes) return
    setError(null)
    void removeMutation.mutate()
  }

  return (
    <Switch>
      <Match when={memberQuery.isPending}>
        <LoadingState />
      </Match>
      <Match when={memberQuery.isError}>
        <ErrorAlert error={memberQuery.error} />
      </Match>
      <Match when={memberQuery.isSuccess}>
        {(() => {
          const m = () => memberQuery.data!
          const rootWritable = () => rootQuery.isSuccess && writable(rootQuery.data)
          const canToggleStatus = () => m().status !== "removed" && rootWritable()
          const canRemove = () => m().status !== "removed" && rootWritable()

          return (
            <>
              <PageHead
                crumbs={rootQuery.isSuccess && <NodeCrumbs node={rootQuery.data} tail="Member" />}
                eyebrow={<Id value={m().id} copy />}
                title={
                  <span class="inline-flex flex-wrap items-center gap-2.5">
                    <span>{m().name ?? "Member"}</span>
                    <Status value={m().status} />
                  </span>
                }
                actions={
                  <>
                    <Show when={canToggleStatus() && m().status === "active"}>
                      <Button
                        size="sm"
                        disabled={statusMutation.isPending}
                        onClick={() => {
                          setError(null)
                          void statusMutation.mutate("suspended")
                        }}
                      >
                        Suspend
                      </Button>
                    </Show>
                    <Show when={canToggleStatus() && m().status === "suspended"}>
                      <Button
                        size="sm"
                        disabled={statusMutation.isPending}
                        onClick={() => {
                          setError(null)
                          void statusMutation.mutate("active")
                        }}
                      >
                        Reactivate
                      </Button>
                    </Show>
                    <Show when={canRemove()}>
                      <Button
                        variant="danger"
                        size="sm"
                        disabled={removeMutation.isPending}
                        onClick={() => void onRemove()}
                      >
                        Remove member
                      </Button>
                    </Show>
                  </>
                }
              />

              <ErrorAlert error={error()} onDismiss={() => setError(null)} />

              <Card>
                <CardBody>
                  <DetailList>
                    <DetailRow label="Member ID">
                      <Id value={m().id} copy />
                    </DetailRow>
                    <DetailRow label="Type">
                      <Show when={m().type === "user"} fallback="service account">
                        <span class="inline-flex flex-wrap items-center gap-2">
                          <span>user</span>
                          <PersonLink memberId={m().id} />
                        </span>
                      </Show>
                    </DetailRow>
                    <Show when={m().email}>
                      <DetailRow label="Email">
                        <span class="text-sm text-text">{m().email}</span>
                      </DetailRow>
                    </Show>
                    <DetailRow label="Status">
                      <Status value={m().status} />
                    </DetailRow>
                  </DetailList>
                </CardBody>
              </Card>

              <Show when={m().status !== "removed"}>
                <AtRoot rootId={nodeId()} memberId={m().id} />
                <Show when={m().type === "user"}>
                  <section class="space-y-3">
                    <h2 class="text-sm font-semibold text-text">API keys</h2>
                    <KeysTable
                      base={path`/services/identity/nodes/${nodeId()}/members/${m().id}/keys`}
                      canRevoke={rootWritable()}
                      onPurged={() => void queryClient.invalidateQueries({ queryKey: queryKeys.node(nodeId()) })}
                    />
                  </section>
                </Show>
              </Show>
            </>
          )
        })()}
      </Match>
    </Switch>
  )
}

/** The person behind a member (`GET /members/{member_id}/user`). Gone once deleted. */
function PersonLink(props: { memberId: string }) {
  const personQuery = useQuery(() => queries.memberUser(props.memberId))

  return (
    <Show when={!personQuery.isPending}>
      <Show
        when={personQuery.isSuccess}
        fallback={<span class="text-xs text-muted">(account deleted)</span>}
      >
        <Link
          to="/users/$userId"
          params={{ userId: personQuery.data!.id }}
          class="font-medium text-accent-text hover:underline underline-offset-2"
        >
          {personQuery.data!.name ?? personQuery.data!.id}
        </Link>
      </Show>
    </Show>
  )
}

/** What the member holds at the root (`GET /nodes/{root_id}/memberships/{member_id}`). */
function AtRoot(props: { rootId: string; memberId: string }) {
  const membershipQuery = useQuery(() => ({
    ...queries.membership(props.rootId, props.memberId),
    enabled: MANAGES_ROLES,
  }))

  const isDisabled = () =>
    !MANAGES_ROLES || (membershipQuery.error instanceof ApiError && membershipQuery.error.status === 404)

  return (
    <section class="space-y-3">
      <h2 class="text-sm font-semibold text-text">At the root</h2>
      <Switch>
        <Match when={isDisabled()}>
          <EmptyState
            title="Managed by external authorizer"
            description="Roles and permissions for this deployment are decided by its external authorizer rather than built-in RBAC bindings."
          />
        </Match>
        <Match when={membershipQuery.isPending}>
          <LoadingState />
        </Match>
        <Match when={membershipQuery.isError}>
          <ErrorAlert error={membershipQuery.error} />
        </Match>
        <Match when={membershipQuery.isSuccess}>
          <Switch>
            <Match when={membershipQuery.data!.bindings === undefined}>
              <EmptyState
                title="Managed by external authorizer"
                description="Roles and permissions for this deployment are decided by its external authorizer rather than built-in RBAC bindings."
              />
            </Match>
            <Match when={membershipQuery.data!.bindings!.length === 0}>
              <EmptyState
                title="No binding at the root"
                description="Bindings below the root are listed on each node's Bindings tab."
              />
            </Match>
            <Match when={membershipQuery.data!.bindings!.length > 0}>
              <Card>
                <CardHead>
                  <span class="text-xs font-medium text-muted">Effective root access</span>
                </CardHead>
                <CardBody>
                  <DetailList>
                    <DetailRow label="Roles">
                      <div class="flex flex-wrap gap-1.5">
                        <For each={membershipQuery.data!.bindings ?? []}>
                          {(b) => <Chip>{b.role}</Chip>}
                        </For>
                      </div>
                    </DetailRow>
                    <DetailRow label="Permissions">
                      <Show
                        when={!HAS_AUTHORIZER}
                        fallback={<span class="text-xs text-muted">Managed by external authorizer</span>}
                      >
                        <Show
                          when={(membershipQuery.data!.permissions?.length ?? 0) > 0}
                          fallback={<span class="text-xs text-muted">none</span>}
                        >
                          <div class="flex flex-wrap gap-1.5">
                            <For each={membershipQuery.data!.permissions ?? []}>
                              {(p) => <Chip>{p}</Chip>}
                            </For>
                          </div>
                        </Show>
                      </Show>
                    </DetailRow>
                  </DetailList>
                </CardBody>
              </Card>
            </Match>
          </Switch>
        </Match>
      </Switch>
    </section>
  )
}
