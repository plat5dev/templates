import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { useLocation, useNavigate } from "@tanstack/solid-router"
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { api } from "../api/endpoints"
import { queries, queryKeys } from "../api/queries"
import type { AuditEvent } from "../api/types"
import { useAuth } from "../auth/AuthContext"
import { idpSubject } from "../auth/session"
import { AuditEventRow } from "../components/AuditEventRow"
import { ErrorAlert } from "../components/ErrorAlert"
import {
  Badge,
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
import { Field, FieldDescription, FieldLabel, Input, Textarea } from "../components/ui/Field"
import { confirm, toast } from "../components/ui/overlays"
import { Tabs, TabsList, TabsPanel, TabsTab } from "../components/ui/Tabs"
import { useRouteChecks } from "../org/routeChecks"

/**
 * You, as a person: your account, this app's profile, and personal activity.
 * Navigating to `/user#delete-account` triggers the delete confirmation dialog.
 */
export function UserPage() {
  const { logout } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [tab, setTab] = createSignal<"profile" | "activity">("profile")
  const [name, setName] = createSignal("")
  const [bio, setBio] = createSignal("")
  const [error, setError] = createSignal<unknown>(null)

  const userQuery = useQuery(() => queries.user())
  const profileQuery = useQuery(() => queries.profile())
  const orgsQuery = useQuery(() => queries.myNodes("organization", false))
  const auditQuery = useInfiniteQuery(() => queries.myAudit())

  const can = useRouteChecks(() => ({
    rename: { method: "PATCH", path: "/user" },
    remove: { method: "DELETE", path: "/user" },
    profile: { method: "PUT", path: "/user/profile" },
  }))

  createEffect(
    () => (userQuery.isSuccess ? userQuery.data.name ?? "" : ""),
    (v) => {
      setName(v)
    },
  )

  createEffect(
    () => (profileQuery.isSuccess ? profileQuery.data.bio : ""),
    (v) => {
      setBio(v)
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

  const profileMutation = useMutation(() => ({
    mutationFn: (nextBio: string) => api.putProfile(nextBio),
    onSuccess: async () => {
      setError(null)
      toast.success("Profile saved")
      await queryClient.invalidateQueries({ queryKey: queryKeys.profile() })
    },
    onError: (err) => setError(err),
  }))

  const deleteMutation = useMutation(() => ({
    mutationFn: () => api.deleteUser(),
    onSuccess: () => {
      logout()
    },
    onError: (err) => setError(err),
  }))

  async function onDeleteAccount() {
    const yes = await confirm({
      title: "Delete your account?",
      description: "You will leave every organization and all of your personal API keys will stop working.",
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

  function onSaveProfile(e: SubmitEvent) {
    e.preventDefault()
    if (!can.profile) return
    void profileMutation.mutate(bio())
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
      <PageHead eyebrow="/user" title="Profile" lede="Your account settings, app profile, and personal activity." />
      <ErrorAlert error={error()} onDismiss={() => setError(null)} />
      <Show when={userQuery.isError}>
        <ErrorAlert error={userQuery.error} />
      </Show>
      <Show when={profileQuery.isError}>
        <ErrorAlert error={profileQuery.error} />
      </Show>

      <Tabs value={tab()} onValueChange={(v) => v && setTab(v as "profile" | "activity")}>
        <TabsList aria-label="Profile sections">
          <TabsTab value="profile">Account &amp; Profile</TabsTab>
          <TabsTab value="activity">Your activity</TabsTab>
        </TabsList>

        <TabsPanel value="profile">
          <Switch>
            <Match when={userQuery.isPending || profileQuery.isPending}>
              <LoadingState>Loading profile…</LoadingState>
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
                          Shown in every organization you belong to. When cleared, your next sign-in can seed it again.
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
                        An organization can add you directly with this identifier.
                      </p>
                    </div>
                  </CardBody>
                </Card>

                <form onSubmit={onSaveProfile}>
                  <Card>
                    <CardHead>
                      <h2 class="text-sm font-semibold text-text">App profile</h2>
                      <Badge>your API</Badge>
                    </CardHead>
                    <CardBody>
                      <p class="text-xs text-text-2">
                        Your application&apos;s own data about you, stored at <code>/user/profile</code>.
                      </p>
                      <Show when={profileQuery.isSuccess}>
                        <div class="space-y-1">
                          <div class="text-xs font-medium text-text">User ID</div>
                          <div class="flex items-center gap-1.5">
                            <code class="text-xs text-text break-all">{profileQuery.data.user_id}</code>
                            <CopyButton value={profileQuery.data.user_id} label="User ID" />
                          </div>
                        </div>
                      </Show>
                      <Field name="bio">
                        <FieldLabel>Bio</FieldLabel>
                        <Textarea
                          rows={3}
                          value={bio()}
                          onValueChange={setBio}
                          maxlength={2000}
                          readonly={!can.profile}
                          placeholder="Tell your teammates a bit about yourself…"
                        />
                      </Field>
                    </CardBody>
                    <Show when={can.profile}>
                      <CardFoot>
                        <Button type="submit" variant="primary" disabled={profileMutation.isPending}>
                          {profileMutation.isPending ? "Saving…" : "Save profile"}
                        </Button>
                      </CardFoot>
                    </Show>
                  </Card>
                </form>

                <Show when={can.remove}>
                  <Card danger>
                    <CardHead>
                      <h2 class="text-sm font-semibold text-danger">Danger zone</h2>
                    </CardHead>
                    <CardBody>
                      <p class="text-sm text-text-2">
                        Permanently delete your account, leave every organization, and revoke all personal API keys.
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
              Changes you made on your own routes at <code>/user/audit-events</code>. Activity inside an
              organization appears in that organization&apos;s audit log.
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
