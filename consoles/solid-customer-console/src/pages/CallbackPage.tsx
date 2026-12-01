import { createSignal, onSettled, Show } from "solid-js"
import { inviteRefused } from "../api/client"
import { api } from "../api/endpoints"
import { getKind, nodeHome, ROOT_KIND, ROOT_PATH } from "../api/tree"
import { clearStashedInvite, completeLogin, peekStashedInvite } from "../auth/session"
import { ErrorAlert } from "../components/ErrorAlert"
import { Card, CardBody, LoadingState } from "../components/ui/Badge"
import { buttonClass } from "../components/ui/Button"

let callbackStarted = false

export function CallbackPage() {
  const [error, setError] = createSignal<unknown>(null)
  const [refused, setRefused] = createSignal(false)

  onSettled(() => {
    if (callbackStarted) return
    callbackStarted = true
    void (async () => {
      try {
        const params = new URLSearchParams(window.location.search)
        const oauthState = params.get("state")
        const token = peekStashedInvite(oauthState)
        const returnTo = await completeLogin(window.location.search)
        if (token) {
          try {
            const { node } = await api.redeemInvite(token)
            clearStashedInvite(oauthState)
            window.location.replace(nodeHome(node))
          } catch (e: unknown) {
            if (inviteRefused(e)) {
              clearStashedInvite(oauthState)
              setRefused(true)
            }
            throw e
          }
          return
        }
        window.location.replace(returnTo || "/")
      } catch (e: unknown) {
        setError(e)
      }
    })()
  })

  return (
    <Show when={error()} fallback={<LoadingState full>Completing sign-in…</LoadingState>}>
      <div class="grid min-h-[60vh] place-items-center py-8">
        <Card class="w-[min(26rem,100%)]">
          <CardBody>
            <h1 class="text-lg font-semibold tracking-tight text-text">
              {refused() ? "This invite can't be used" : "Sign-in failed"}
            </h1>
            <ErrorAlert error={error()} />
            <div class="flex flex-wrap items-center gap-2">
              <Show when={!refused()}>
                <a class={buttonClass("primary")} href="/login">
                  Try again
                </a>
              </Show>
              <a class={buttonClass(refused() ? "primary" : "default")} href={ROOT_PATH}>
                {getKind(ROOT_KIND).plural}
              </a>
            </div>
          </CardBody>
        </Card>
      </div>
    </Show>
  )
}
