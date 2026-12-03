import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { useLocation, useNavigate } from "@tanstack/solid-router"
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { api } from "../api/endpoints"
import { queries, queryKeys } from "../api/queries"
import { getKind, ROOT_KIND } from "../api/tree"
import type { AuditEvent } from "../api/types"
import { useAuth } from "../auth/AuthContext"
import { idpSubject } from "../auth/session"
import { AuditEventRow } from "../components/AuditEventRow"
import { ErrorAlert } from "../components/ErrorAlert"
import {
  Card,
  CardBody,
  CardFoot,
  CardHead,
  CopyButton,
  EmptyState,
  LoadingState,
  PageHead,
  Status,
} from "../components/ui/Badge"
import { Button } from "../components/ui/Button"
import { Field, FieldDescription, FieldLabel, Input } from "../components/ui/Field"
import { confirm, toast } from "../components/ui/overlays"
import { Tabs, TabsList, TabsPanel, TabsTab } from "../components/ui/Tabs"
import { useRouteChecks } from "../org/routeChecks"

/**
 * You, as a person: your account settings and personal activity.
 * Navigating to `/user#delete-account` triggers the delete confirmation dialog.
 */
export function UserPage() {
  const { logout } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const rootLabelLower = getKind(ROOT_KIND).label.toLowerCase()

  const [tab, setTab] = createSignal<"profile" | "activity">("profile")
  const [name, setName] = createSignal("")
  const [error, setError] = createSignal<unknown>(null)

  const userQuery = useQuery(() => queries.user())
  const orgsQuery = useQuery(() => queries.myNodes(ROOT_KIND, false))
  const auditQuery = useInfiniteQuery(() => queries.myAudit())

  const can = useRouteChecks(() => ({
    rename: { method: "PATCH", path: "/user" },
    remove: { method: "DELETE", path: "/user" },
  }))

  createEffect(
    () => (userQuery.isSuccess ? userQuery.data.name ?? "" : ""),
    (v) => {
      setName(v)
    },
  )

  const nameMutation = useMutation(() => ({
    mutationFn: (next: string | null) => api.setName(next),
    onSuccess: async (u) => {
      setName(u.name ?? "")
      setError(null)
      toast.success(u.name ? "Name updated" : "Name cleared")
      await queryClient.invalidateQueries({ queryKey: queryKeys.user() })
    },
    onError: (err) => setError(err),
  }))

  const deleteMutation = useMutation(() => ({
    mutationFn: () => api.deleteUser(),
    onSuccess: () => {
      void logout()
    },
    onError: (err) => setError(err),
  }))

  async function onDeleteAccount() {
    const yes = await confirm({
      title: "Delete your account?",
      description: `You will leave every ${rootLabelLower} and all of your personal API keys will stop working.`,
      confirmLabel: "Delete account",
      danger: true,
    })
    if (!yes) return
    setError(null)
    void deleteMutation.mutate()
  }

  // Profile menu's "Delete account" links to `/user#delete-account`.
  createEffect(
    () => ({ hash: location().hash, ready: !userQuery.isPending }),
    ({ hash, ready }) => {
      if (ready && (hash === "delete-account" || hash === "#delete-account")) {
        void navigate({ to: "/user", hash: "", replace: true })
        void onDeleteAccount()
      }
    },
  )

  function onSaveName(e: SubmitEvent) {
    e.preventDefault()
    if (!can.rename || !name().trim()) return
    void nameMutation.mutate(name().trim())
  }

  const events = createMemo(() =>
    auditQuery.isSuccess ? auditQuery.data.pages.flatMap((p) => p.audit_events) : [],
  )

  function where(e: AuditEvent) {
    const rootId = e.named_node_ids[0]
    if (!rootId) return undefined
    const orgs = orgsQuery.isSuccess ? orgsQuery.data : []
    return <>in {orgs.find((o) => o.id === rootId)?.display_name ?? <code>{rootId}</code>}</>
  }

  const subject = () => idpSubject()

  return (
    <>
      <PageHead eyebrow="/user" title="Account" lede="Your account settings and personal activity." />
      <ErrorAlert error={error()} onDismiss={() => setError(null)} />
      <Show when={userQuery.isError}>
        <ErrorAlert error={userQuery.error} />
      </Show>

      <Tabs value={tab()} onValueChange={(v) => v && setTab(v as "profile" | "activity")}>
        <TabsList aria-label="Account sections">
          <TabsTab value="profile">Account</TabsTab>
          <TabsTab value="activity">Your activity</TabsTab>
        </TabsList>

        <TabsPanel value="profile">
          <Switch>
            <Match when={userQuery.isPending}>
              <LoadingState>Loading account…</LoadingState>
            </Match>
            <Match when={true}>
              <div class="max-w-2xl space-y-5">
                <Card>
                  <CardHead>
                    <h2 class="text-sm font-semibold text-text">Account</h2>
                    <Show when={userQuery.isSuccess}>
                      <Status value={userQuery.data.status} />
                    </Show>
                  </CardHead>
                  <CardBody>
                    <form onSubmit={onSaveName} class="space-y-2">
                      <Field name="user_name">
                        <FieldLabel>Name</FieldLabel>
                        <div class="flex flex-wrap items-center gap-2">
                          <Input
                            value={name()}
                            onValueChange={setName}
                            readonly={!can.rename}
                            maxlength={128}
                            placeholder="None yet"
                            class="flex-1 basis-48"
                          />
                          <Show when={can.rename}>
                            <Button
                              type="submit"
                              variant="primary"
                              disabled={
                                nameMutation.isPending ||
                                !name().trim() ||
                                name().trim() === (userQuery.isSuccess ? userQuery.data.name ?? "" : "")
                              }
                            >
                              Save
                            </Button>
                          </Show>
                          <Show when={can.rename && userQuery.isSuccess && userQuery.data.name}>
                            <Button
                              disabled={nameMutation.isPending}
                              onClick={() => void nameMutation.mutate(null)}
                            >
                              Clear
                            </Button>
                          </Show>
                        </div>
                        <FieldDescription>
                          Shown in every {rootLabelLower} you belong to. When cleared, your next sign-in can seed it again.
                        </FieldDescription>
                      </Field>
                    </form>

                    <Show when={userQuery.isSuccess && userQuery.data.email}>
                      <div class="space-y-1">
                        <div class="text-xs font-medium text-text">Email</div>
                        <div class="text-sm text-text-2">{userQuery.data!.email}</div>
                      </div>
                    </Show>

                    <div class="space-y-1">
                      <div class="text-xs font-medium text-text">IdP subject</div>
                      <div class="flex items-center gap-1.5">
                        <code class="text-xs text-text select-all break-all">{subject() ?? "…"}</code>
                        <Show when={subject()}>
                          {(sub) => <CopyButton value={sub()} label="IdP subject" />}
                        </Show>
                      </div>
                      <p class="text-xs text-muted">
                        A {rootLabelLower} can add you directly with this identifier.
                      </p>
                    </div>
                  </CardBody>
                </Card>

                <Show when={can.remove}>
                  <Card danger>
                    <CardHead>
                      <h2 class="text-sm font-semibold text-danger">Danger zone</h2>
                    </CardHead>
                    <CardBody>
                      <p class="text-sm text-text-2">
                        Permanently delete your account, leave every {rootLabelLower}, and revoke all personal API keys.
                      </p>
                    </CardBody>
                    <CardFoot>
                      <Button
                        variant="danger"
                        disabled={deleteMutation.isPending}
                        onClick={() => void onDeleteAccount()}
                      >
                        Delete account
                      </Button>
                    </CardFoot>
                  </Card>
                </Show>
              </div>
            </Match>
          </Switch>
        </TabsPanel>

        <TabsPanel value="activity">
          <div class="space-y-4">
            <p class="text-sm text-text-2">
              Changes you made on your own routes at <code>/user/audit-events</code>. Activity inside a{" "}
              {rootLabelLower} appears in its audit log.
            </p>
            <Switch>
              <Match when={auditQuery.isPending}>
                <LoadingState />
              </Match>
              <Match when={auditQuery.isError}>
                <p class="text-xs text-muted">Not available: this deployment runs without audit.</p>
              </Match>
              <Match when={auditQuery.isSuccess}>
                <Show
                  when={events().length > 0}
                  fallback={
                    <div class="rounded-xl border border-rule bg-surface">
                      <EmptyState title="No events yet" />
                    </div>
                  }
                >
                  <div class="divide-y divide-rule rounded-xl border border-rule bg-surface">
                    <For each={events()}>
                      {(e) => <AuditEventRow event={e} actor="You" where={where(e)} />}
                    </For>
                  </div>
                </Show>
                <Show when={auditQuery.hasNextPage}>
                  <div>
                    <Button
                      size="sm"
                      disabled={auditQuery.isFetchingNextPage}
                      onClick={() => void auditQuery.fetchNextPage()}
                    >
                      {auditQuery.isFetchingNextPage ? "Loading…" : "Load older events"}
                    </Button>
                  </div>
                </Show>
              </Match>
            </Switch>
          </div>
        </TabsPanel>
      </Tabs>
    </>
  )
}
