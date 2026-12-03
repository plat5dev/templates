import { Navigate, useLocation, useNavigate } from "@tanstack/solid-router"
import { createEffect, createSignal, Match, Show, Switch } from "solid-js"
import { inviteRefused } from "../api/client"
import { api } from "../api/endpoints"
import { nodeHome, ROOT_PATH } from "../api/tree"
import { useAuth } from "../auth/AuthContext"
import { safeReturnTo } from "../auth/returnTo"
import {
  captureInviteQuery,
  clearStashedInvite,
  INVITE_QUERY,
  peekStashedInvite,
} from "../auth/session"
import { ErrorAlert } from "../components/ErrorAlert"
import { Card, CardBody, LoadingState } from "../components/ui/Badge"
import { Button } from "../components/ui/Button"

export function LoginPage() {
  const { ready, authenticated, login } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()

  const search = () => location().search as { from?: string; expired?: string }
  const from = () => safeReturnTo(search()?.from, "/user")
  const expired = () => Boolean(search()?.expired)

  const [error, setError] = createSignal<unknown>(null)
  const [joining, setJoining] = createSignal(false)
  const [refused, setRefused] = createSignal(false)
  const [pendingInvite, setPendingInvite] = createSignal(
    new URLSearchParams(window.location.search).has(INVITE_QUERY) || Boolean(peekStashedInvite()),
  )

  // Stash `?invite=` with a short TTL and strip it from the URL, but never
  // auto-accept or auto-redirect on GET/page load — require an explicit click.
  createEffect(
    () => ready(),
    (isReady) => {
      if (!isReady) return
      const token = captureInviteQuery()
      setPendingInvite(Boolean(token))
    },
  )

  function redeemFailed(e: unknown) {
    if (inviteRefused(e)) {
      clearStashedInvite()
      setPendingInvite(false)
      setRefused(true)
    }
    setJoining(false)
    setError(e)
  }

  function onAcceptInvite() {
    setError(null)
    if (!authenticated()) {
      void login("/login").catch((e: unknown) => setError(e))
      return
    }
    const token = peekStashedInvite()
    if (!token) {
      setPendingInvite(false)
      setError(new Error("This invitation has expired. Ask for a new invite link."))
      return
    }
    setJoining(true)
    void (async () => {
      try {
        const { node } = await api.redeemInvite(token)
        clearStashedInvite()
        setPendingInvite(false)
        window.location.replace(nodeHome(node))
      } catch (e: unknown) {
        redeemFailed(e)
      }
    })()
  }

  function onDeclineInvite() {
    clearStashedInvite()
    setPendingInvite(false)
    setError(null)
    if (authenticated()) {
      void navigate({ to: ROOT_PATH as never, replace: true })
    }
  }

  function onSignIn() {
    setError(null)
    void login(from()).catch((e: unknown) => setError(e))
  }

  return (
    <Switch>
      <Match when={!ready()}>
        <LoadingState full>Loading session…</LoadingState>
      </Match>
      <Match when={authenticated() && !pendingInvite() && !joining() && !refused()}>
        <Navigate to={from() as never} replace />
      </Match>
      <Match when={joining()}>
        <LoadingState full>Accepting invitation…</LoadingState>
      </Match>
      <Match when={refused()}>
        <div class="grid min-h-[60vh] place-items-center py-8">
          <Card class="w-[min(26rem,100%)]">
            <CardBody>
              <h1 class="text-lg font-semibold tracking-tight text-text">This invite can&apos;t be used</h1>
              <ErrorAlert error={error()} />
              <Button variant="primary" size="lg" block onClick={() => void navigate({ to: ROOT_PATH as never })}>
                Continue
              </Button>
            </CardBody>
          </Card>
        </div>
      </Match>
      <Match when={pendingInvite()}>
        <div class="grid min-h-[60vh] place-items-center py-8">
          <Card class="w-[min(26rem,100%)]">
            <CardBody>
              <h1 class="text-lg font-semibold tracking-tight text-text">Accept invitation</h1>
              <ErrorAlert error={error()} onDismiss={() => setError(null)} />
              <p class="text-sm text-text-2">
                {authenticated()
                  ? "You've been invited to join a workspace. Accept to join with your signed-in account, or decline to dismiss this invitation."
                  : "You've been invited to join a workspace. Sign in or create an account to review and accept this invitation."}
              </p>
              <div class="flex flex-col gap-2">
                <Button variant="primary" size="lg" block onClick={onAcceptInvite}>
                  {authenticated() ? "Accept invitation" : "Sign in to accept invitation"}
                </Button>
                <Button variant="default" size="md" block onClick={onDeclineInvite}>
                  Decline
                </Button>
              </div>
            </CardBody>
          </Card>
        </div>
      </Match>
      <Match when={true}>
        <div class="grid min-h-[60vh] place-items-center py-8">
          <Card class="w-[min(26rem,100%)]">
            <CardBody>
              <h1 class="text-lg font-semibold tracking-tight text-text">
                {expired() ? "Session expired" : "Sign in"}
              </h1>
              <Show when={expired()}>
                <p class="rounded-md border border-rule bg-surface-2 px-3 py-2 text-xs text-text-2">
                  Your session has expired. Please sign in again to continue.
                </p>
              </Show>
              <ErrorAlert error={error()} onDismiss={() => setError(null)} />
              <p class="text-sm text-text-2">Sign in, or create an account, to continue.</p>
              <Button variant="primary" size="lg" block onClick={onSignIn}>
                Continue to sign-in
              </Button>
            </CardBody>
          </Card>
        </div>
      </Match>
    </Switch>
  )
}
