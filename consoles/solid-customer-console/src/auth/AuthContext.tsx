import type { JSX } from "@solidjs/web"
import { useQueryClient } from "@tanstack/solid-query"
import { createContext, createSignal, useContext, type Accessor } from "solid-js"
import { setTokenProvider } from "../api/client"
import { beginLogin, clearSession, getAccessToken, isLoggedIn } from "./session"

export type AuthState = {
  ready: Accessor<boolean>
  authenticated: Accessor<boolean>
  login: (returnTo?: string) => Promise<void>
  logout: () => void
  refresh: () => void
}

const AuthContext = createContext<AuthState>()

export function AuthProvider(props: { children: JSX.Element }) {
  const queryClient = useQueryClient()
  const [authenticated, setAuthenticated] = createSignal(isLoggedIn())
  const [ready] = createSignal(true)

  // Register immediately so the first query has a token provider.
  setTokenProvider(async () => {
    try {
      const token = await getAccessToken()
      if (!token) setAuthenticated(false)
      return token
    } catch {
      setAuthenticated(false)
      return null
    }
  })

  const refresh = () => {
    setAuthenticated(isLoggedIn())
  }

  const login = async (returnTo?: string) => {
    await beginLogin(returnTo ?? window.location.pathname + window.location.search)
  }

  const logout = () => {
    clearSession()
    queryClient.clear()
    setAuthenticated(false)
  }

  return (
    <AuthContext value={{ ready, authenticated, login, logout, refresh }}>
      {props.children}
    </AuthContext>
  )
}

export function useAuth(): AuthState {
  return useContext(AuthContext)
}
