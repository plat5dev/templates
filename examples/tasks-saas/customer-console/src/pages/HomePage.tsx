import { Link, useNavigate } from "@tanstack/solid-router"
import { createSignal, Match, onSettled, Switch } from "solid-js"
import { api } from "../api/endpoints"
import { nodeHome } from "../api/tree"
import { appName } from "../appName"
import { useAuth } from "../auth/AuthContext"
import { ErrorAlert } from "../components/ErrorAlert"
import { LoadingState } from "../components/ui/Badge"
import { Button, buttonClass } from "../components/ui/Button"
import { forgetScope, lastScope } from "../org/lastScope"

/** `/`: signed out, the app hero; signed in, the last readable scope else `/orgs`. */
export function HomePage() {
  const { ready, authenticated, login } = useAuth()
  const [error, setError] = createSignal<unknown>(null)

  return (
    <Switch>
      <Match when={!ready()}>
        <LoadingState full>Loading session…</LoadingState>
      </Match>
      <Match when={authenticated()}>
        <Landing />
      </Match>
      <Match when={!authenticated()}>
        <section class="max-w-2xl space-y-5 py-12">
          <p class="font-mono text-xs text-muted">your app, on plat5</p>
          <h1 class="text-4xl font-semibold tracking-tight text-text leading-[1.08] sm:text-5xl">
            {appName}
          </h1>
          <p class="max-w-xl text-base text-text-2">
            Sign in, pick an organization, and work on its projects with your team.
          </p>
          <ErrorAlert error={error()} onDismiss={() => setError(null)} />
          <div class="flex flex-wrap items-center gap-3 pt-2">
            <Button
              variant="primary"
              size="lg"
              onClick={() => {
                setError(null)
                void login("/").catch((e: unknown) => setError(e))
              }}
            >
              Sign in
            </Button>
            <Link to="/learn" class={buttonClass("ghost", "lg")}>
              How it works
            </Link>
          </div>
        </section>
      </Match>
    </Switch>
  )
}

function Landing() {
  const navigate = useNavigate()

  onSettled(() => {
    const path = lastScope()
    const goOrgs = () => {
      forgetScope()
      void navigate({ to: "/orgs", replace: true })
    }
    if (!path) {
      goOrgs()
      return
    }
    api.getNode(path).then((node) => {
      if (node.status === "active") void navigate({ to: nodeHome(node) as never, replace: true })
      else goOrgs()
    }, goOrgs)
  })

  return <LoadingState full>Opening workspace…</LoadingState>
}
