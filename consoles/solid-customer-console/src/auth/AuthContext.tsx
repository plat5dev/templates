import type { JSX } from "@solidjs/web"
import { useQueryClient } from "@tanstack/solid-query"
import { createContext, createSignal, onCleanup, useContext, type Accessor } from "solid-js"
import { setTokenProvider, setUnauthorizedHandler } from "../api/client"
import {
  beginLogin,
  clearSession,
  getAccessToken,
  isLoggedIn,
  logoutSession,
  safeReturnTo,
} from "./session"

export type AuthState = {
  ready: Accessor<boolean>
  authenticated: Accessor<boolean>
  sessionExpired: Accessor<boolean>
  login: (returnTo?: string) => Promise<void>
  logout: () => Promise<void>
  refresh: () => void
}

const AuthContext = createContext<AuthState>()

export function AuthProvider(props: { children: JSX.Element }) {
  const queryClient = useQueryClient()
  const [authenticated, setAuthenticated] = createSignal(isLoggedIn())
  const [sessionExpired, setSessionExpired] = createSignal(false)
  const [ready] = createSignal(true)

  const expireSession = () => {
    clearSession()
    queryClient.clear()
    setSessionExpired(true)
    setAuthenticated(false)
  }

  // Register immediately so the first query has a token provider and 401 handler.
  setTokenProvider(async () => {
    try {
      const token = await getAccessToken()
      if (!token && authenticated()) expireSession()
      return token
    } catch {
      expireSession()
      return null
    }
  })

  setUnauthorizedHandler(expireSession)
  onCleanup(() => setUnauthorizedHandler(() => {}))

  const refresh = () => {
    const loggedIn = isLoggedIn()
    if (loggedIn) setSessionExpired(false)
    setAuthenticated(loggedIn)
  }

  const login = async (returnTo?: string) => {
    setSessionExpired(false)
    const fallback = `${window.location.pathname}${window.location.search}${window.location.hash}`
    await beginLogin(safeReturnTo(returnTo ?? fallback))
  }

  const logout = async () => {
    setSessionExpired(false)
    queryClient.clear()
    setAuthenticated(false)
    await logoutSession()
  }

  return (
    <AuthContext value={{ ready, authenticated, sessionExpired, login, logout, refresh }}>
      {props.children}
    </AuthContext>
  )
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider")
  return ctx
}
