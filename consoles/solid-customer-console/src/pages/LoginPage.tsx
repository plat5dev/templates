import { Navigate, useLocation, useNavigate } from "@tanstack/solid-router"
import { createEffect, createSignal, Match, Switch } from "solid-js"
import { inviteRefused } from "../api/client"
import { api } from "../api/endpoints"
import { nodeHome, ROOT_PATH } from "../api/tree"
import { useAuth } from "../auth/AuthContext"
import {
  captureInviteQuery,
  clearStashedInvite,
  INVITE_QUERY,
  peekStashedInvite,
} from "../auth/session"
import { ErrorAlert } from "../components/ErrorAlert"
import { Card, CardBody, LoadingState } from "../components/ui/Badge"
import { Button } from "../components/ui/Button"

let inviteLoginStarted: string | null = null
let inviteRedeemStarted: string | null = null

export function LoginPage() {
  const { ready, authenticated, login } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()

  const from = () => {
    const s = location().search as { from?: string }
    return s?.from && s.from.startsWith("/") ? s.from : "/user"
  }

  const [error, setError] = createSignal<unknown>(null)
  const [joining, setJoining] = createSignal(false)
  const [refused, setRefused] = createSignal(false)
  const [pendingInvite, setPendingInvite] = createSignal(
    new URLSearchParams(window.location.search).has(INVITE_QUERY) || Boolean(peekStashedInvite()),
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

  createEffect(
    () => ({ isReady: ready(), isAuth: authenticated() }),
    ({ isReady, isAuth }) => {
      if (!isReady) return

      const token = captureInviteQuery()
      if (token) setPendingInvite(true)
      if (!token) return

      if (isAuth) {
        if (inviteRedeemStarted === token) return
        inviteRedeemStarted = token
        setJoining(true)
        void (async () => {
          try {
            const { node } = await api.redeemInvite(token)
            clearStashedInvite()
            window.location.replace(nodeHome(node))
          } catch (e: unknown) {
            inviteRedeemStarted = null
            redeemFailed(e)
          }
        })()
        return
      }

      if (inviteLoginStarted === token) return
      inviteLoginStarted = token
      void login(ROOT_PATH).catch((e: unknown) => {
        inviteLoginStarted = null
        setError(e)
      })
    },
  )

  function onContinue() {
    if (pendingInvite() && authenticated()) {
      const token = peekStashedInvite()
      if (!token) return
      setJoining(true)
      void (async () => {
        try {
          const { node } = await api.redeemInvite(token)
          clearStashedInvite()
          window.location.replace(nodeHome(node))
        } catch (e: unknown) {
          redeemFailed(e)
        }
      })()
      return
    }
    setError(null)
    void login(pendingInvite() ? ROOT_PATH : from()).catch((e: unknown) => setError(e))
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
        <LoadingState full>Accepting invite…</LoadingState>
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
      <Match when={true}>
        <div class="grid min-h-[60vh] place-items-center py-8">
          <Card class="w-[min(26rem,100%)]">
            <CardBody>
              <h1 class="text-lg font-semibold tracking-tight text-text">
                {pendingInvite() ? "Accept invite" : "Sign in"}
              </h1>
              <ErrorAlert error={error()} onDismiss={() => setError(null)} />
              <p class="text-sm text-text-2">
                {pendingInvite()
                  ? "You've been invited. Sign in, or create an account, and you'll join."
                  : "Sign in, or create an account, to continue."}
              </p>
              <Button variant="primary" size="lg" block onClick={onContinue}>
                {pendingInvite() && authenticated() ? "Retry" : "Continue to sign-in"}
              </Button>
            </CardBody>
          </Card>
        </div>
      </Match>
    </Switch>
  )
}
