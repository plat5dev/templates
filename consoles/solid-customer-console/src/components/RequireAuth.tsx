import type { JSX } from "@solidjs/web"
import { Navigate, useLocation } from "@tanstack/solid-router"
import { Match, Switch } from "solid-js"
import { useAuth } from "../auth/AuthContext"
import { safeReturnTo } from "../auth/returnTo"
import { LoadingState } from "./ui/Badge"

/** Redirects signed-out visitors to `/login`, remembering where they were heading. */
export function RequireAuth(props: { children: JSX.Element }) {
  const { ready, authenticated, sessionExpired } = useAuth()
  const location = useLocation()

  const targetSearch = () => ({
    from: safeReturnTo(location().href),
    ...(sessionExpired() ? { expired: "1" } : {}),
  })

  return (
    <Switch>
      <Match when={!ready()}>
        <LoadingState full>Loading session…</LoadingState>
      </Match>
      <Match when={!authenticated()}>
        <Navigate to="/login" search={targetSearch()} replace />
      </Match>
      <Match when={authenticated()}>{props.children}</Match>
    </Switch>
  )
}
