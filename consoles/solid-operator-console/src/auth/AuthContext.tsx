import type { JSX } from "@solidjs/web"
import { useQueryClient } from "@tanstack/solid-query"
import { createContext, createSignal, onCleanup, useContext, type Accessor } from "solid-js"
import { setUnauthorizedHandler } from "../api/client"
import { login as startLogin, logoutSession, safeReturnTo } from "./oidc"
import { clearSession, readSession, type Session } from "./session"

export type AuthState = {
  session: Accessor<Session | null>
  sessionExpired: Accessor<boolean>
  login: (returnTo?: string) => Promise<void>
  logout: () => Promise<void>
  refresh: () => void
}

const AuthContext = createContext<AuthState>()

export function AuthProvider(props: { children: JSX.Element }) {
  const queryClient = useQueryClient()
  const [session, setSession] = createSignal<Session | null>(readSession())
  const [sessionExpired, setSessionExpired] = createSignal(false)

  const expireSession = () => {
    clearSession()
    queryClient.clear()
    setSessionExpired(true)
    setSession(null)
  }

  // Register immediately so a 401 from any gateway call clears the local session
  // cleanly and prompts re-authentication without forcing an IdP logout loop.
  setUnauthorizedHandler(expireSession)
  onCleanup(() => setUnauthorizedHandler(() => {}))

  const refresh = () => {
    const next = readSession()
    if (next) setSessionExpired(false)
    setSession(next)
  }

  const login = async (returnTo?: string) => {
    setSessionExpired(false)
    const fallback = `${window.location.pathname}${window.location.search}${window.location.hash}`
    await startLogin(safeReturnTo(returnTo ?? fallback))
  }

  const logout = async () => {
    setSessionExpired(false)
    queryClient.clear()
    setSession(null)
    await logoutSession()
  }

  return (
    <AuthContext value={{ session, sessionExpired, login, logout, refresh }}>
      {props.children}
    </AuthContext>
  )
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider")
  return ctx
}
