import { useLocation } from "@tanstack/solid-router"
import { createContext, createEffect, createMemo, createStore, useContext, type Accessor } from "solid-js"
import { ApiError } from "../api/client"
import { api } from "../api/endpoints"
import { useAuth } from "../auth/AuthContext"
import { toast } from "../components/ui/overlays"
import { ScopeContext } from "./nodeView"

/** The verbs a route takes. */
export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"

/** One request the app makes, by method and public path, with the real slugs and ids filled in. */
export type RouteCheck = { method: Method; path: string }

/**
 * A view's requests, by name. Empty (any falsy value) when there's nothing to ask yet,
 * like a row's action before any row has loaded.
 */
type Maybe = RouteCheck | null | undefined | false | ""
export type Declared<K extends string> = Record<K, Maybe>

/**
 * The layout's links, which each page's batch carries, and where their answers go.
 * `node` is the node in view's (the sidebar's pages and the scope bar's links), carried
 * by the pages of that node; `you` is the profile menu's, carried by every page.
 */
export type NavChecks = {
  /** The node in view's path, or null outside one. */
  path: string | null
  node: Record<string, RouteCheck>
  you: Record<string, RouteCheck>
  answer: (path: string | null, node: Record<string, boolean>, you: Record<string, boolean>) => void
}

export const NavChecksContext = createContext<Accessor<NavChecks> | null>(null)

/** The most checks one call takes. */
const MAX_CHECKS = 100

/**
 * Whether the caller may make each of a view's requests, its buttons' and the requests
 * its links lead to: one `POST /access/routes` per navigation, with the layout's links
 * (the sidebar's pages and the scope bar's for the node in view, and the profile menu's),
 * sent once `ready()` is true. Nothing is sent signed out.
 *
 * Each answer is `false` until it's in, so nothing forbidden flashes. A request declared
 * later (like a row's action once the first row loads) is asked then. The answers only
 * hide things: the gateway decides each request when it's made. A 401 sends the person
 * to sign in again.
 */
export function useRouteChecks<K extends string>(
  declared: Accessor<Declared<K>>,
  ready: Accessor<boolean> = () => true,
): Record<K, boolean> {
  const views = useContext(ScopeContext)
  const navAccessor = useContext(NavChecksContext)
  const { authenticated, login, logout } = useAuth()
  const location = useLocation()

  const [allowed, setAllowed] = createStore<Record<string, boolean>>({})
  const asked = new Set<string>()
  let lastScopeKey = ""

  const inView = createMemo(() => {
    const nav = navAccessor?.()
    const list = views()
    return nav?.path != null && nav.path === list[list.length - 1]?.path
  })

  const signature = createMemo(() => {
    const auth = authenticated()
    const isReady = ready()
    const loc = location()
    const nav = navAccessor?.() ?? null
    const isInView = inView()
    const decl = declared()
    const scopeKey = `${loc.pathname}|${nav?.path ?? ""}|${isInView ? "1" : "0"}`

    const entries: { name: string; check: RouteCheck }[] = []
    for (const [name, check] of Object.entries(decl) as [string, Maybe][]) {
      if (check) entries.push({ name, check })
    }
    return {
      auth,
      isReady,
      here: loc.href,
      nav,
      isInView,
      scopeKey,
      entries,
    }
  })

  createEffect(
    () => signature(),
    (sig) => {
      if (sig.scopeKey !== lastScopeKey) {
        lastScopeKey = sig.scopeKey
        asked.clear()
        setAllowed(() => ({}))
      }
      if (!sig.isReady || !sig.auth) return

      const batch: { name: string; check: RouteCheck }[] = []
      for (const entry of sig.entries) {
        const key = `${entry.name}:${entry.check.method}:${entry.check.path}`
        if (!asked.has(key)) {
          asked.add(key)
          batch.push(entry)
        }
      }

      const layout: [string, Record<string, RouteCheck>][] = [
        ["node:", sig.isInView && sig.nav ? sig.nav.node : {}],
        ["you:", sig.nav?.you ?? {}],
      ]
      for (const [prefix, checks] of layout) {
        for (const [name, check] of Object.entries(checks)) {
          const fullName = prefix + name
          const key = `${fullName}:${check.method}:${check.path}`
          if (!asked.has(key)) {
            asked.add(key)
            batch.push({ name: fullName, check })
          }
        }
      }

      if (batch.length === 0) return

      const scopeAtSend = sig.scopeKey
      const calls: Promise<boolean[]>[] = []
      for (let i = 0; i < batch.length; i += MAX_CHECKS) {
        calls.push(api.checkRoutes(batch.slice(i, i + MAX_CHECKS).map((b) => b.check)))
      }

      void Promise.all(calls).then(
        (parts) => {
          if (scopeAtSend !== lastScopeKey) return
          const answers = parts.flat()
          const own: Record<string, boolean> = {}
          const node: Record<string, boolean> = {}
          const you: Record<string, boolean> = {}
          batch.forEach((b, i) => {
            const yes = answers[i] === true
            if (b.name.startsWith("node:")) node[b.name.slice(5)] = yes
            else if (b.name.startsWith("you:")) you[b.name.slice(4)] = yes
            else own[b.name] = yes
          })
          setAllowed((draft) => {
            for (const [k, v] of Object.entries(own)) draft[k] = v
          })
          if (sig.nav) sig.nav.answer(sig.isInView ? sig.nav.path : null, node, you)
        },
        (e: unknown) => {
          if (e instanceof ApiError && e.status === 401) {
            logout()
            void login(sig.here).catch((err: unknown) => {
              toast.error(err instanceof Error ? err.message : String(err))
            })
          }
        },
      )
    },
  )

  return new Proxy(allowed, {
    get(target, prop) {
      if (typeof prop === "string") return target[prop] === true
      return Reflect.get(target, prop)
    },
  }) as Record<K, boolean>
}
