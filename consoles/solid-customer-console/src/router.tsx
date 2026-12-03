import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  type AnyRoute,
} from "@tanstack/solid-router"
import { CHAIN, getKind, isRoot, ROOT_PATH } from "./api/tree"
import { APP_NODE_PAGES } from "./appPages"
import { AuthProvider } from "./auth/AuthContext"
import { Layout } from "./components/Layout"
import { RequireAuth } from "./components/RequireAuth"
import { AppOverlays } from "./components/ui/overlays"
import { NodeScope } from "./org/NodeScope"
import { AuditPage } from "./pages/AuditPage"
import { BindingsPage } from "./pages/BindingsPage"
import { CallbackPage } from "./pages/CallbackPage"
import { ChildrenPage } from "./pages/ChildrenPage"
import { HomePage } from "./pages/HomePage"
import { InvitesPage } from "./pages/InvitesPage"
import { LoginPage } from "./pages/LoginPage"
import { MemberKeysPage } from "./pages/MemberKeysPage"
import { MembersPage } from "./pages/MembersPage"
import { OrgsPage } from "./pages/OrgsPage"
import { ServiceAccountsPage } from "./pages/ServiceAccountsPage"
import { SettingsPage } from "./pages/SettingsPage"
import { UserKeysPage } from "./pages/UserKeysPage"
import { UserPage } from "./pages/UserPage"

// Paths mirror the gateway's, by slug, built dynamically from `CHAIN` in `src/api/tree.ts`.

const rootRoute = createRootRoute({
  component: () => (
    <AuthProvider>
      <Layout />
      <AppOverlays />
    </AuthProvider>
  ),
  notFoundComponent: () => <Navigate to="/" replace />,
})

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: HomePage,
})

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: (search: Record<string, unknown>): { from?: string; invite?: string; expired?: string } => ({
    from: typeof search.from === "string" ? search.from : undefined,
    invite: typeof search.invite === "string" ? search.invite : undefined,
    expired: typeof search.expired === "string" ? search.expired : undefined,
  }),
  component: LoginPage,
})

const callbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/callback",
  component: CallbackPage,
})

const userRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/user",
  component: () => (
    <RequireAuth>
      <UserPage />
    </RequireAuth>
  ),
})

const userKeysRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/user/keys",
  component: () => (
    <RequireAuth>
      <UserKeysPage />
    </RequireAuth>
  ),
})

const rootsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ROOT_PATH,
  component: () => (
    <RequireAuth>
      <OrgsPage />
    </RequireAuth>
  ),
})

function buildKindRoute(parentRoute: AnyRoute, index: number, prefixPattern: string): AnyRoute {
  const kind = CHAIN[index]!
  const meta = getKind(kind)
  const segmentPath = `/${meta.collection}/$${kind}`
  const fullPattern = `${prefixPattern}${segmentPath}`

  const scopeRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: segmentPath,
    component: function ScopeRoute() {
      const params = scopeRoute.useParams() as () => Record<string, string>
      const slug = () => params()[kind] ?? ""
      return index === 0 ? (
        <RequireAuth>
          <NodeScope kind={kind} slug={slug()} />
        </RequireAuth>
      ) : (
        <NodeScope kind={kind} slug={slug()} />
      )
    },
  })

  const children: AnyRoute[] = [
    createRoute({
      getParentRoute: () => scopeRoute,
      path: "/",
      component: function ScopeIndexRoute() {
        const params = scopeRoute.useParams() as () => Record<string, string>
        return <Navigate to={`${fullPattern}/${meta.home}` as never} params={params() as never} replace />
      },
    }),
  ]

  if (meta.child) {
    const childMeta = getKind(meta.child)
    const childKind = meta.child
    children.push(
      createRoute({
        getParentRoute: () => scopeRoute,
        path: `/${childMeta.collection}`,
        component: () => <ChildrenPage kind={childKind} />,
      }),
    )
  }

  for (const page of APP_NODE_PAGES.filter((p) => p.kind === kind)) {
    children.push(
      createRoute({
        getParentRoute: () => scopeRoute,
        path: `/${page.path}`,
        component: page.component,
      }),
    )
  }

  if (isRoot(kind)) {
    children.push(
      createRoute({
        getParentRoute: () => scopeRoute,
        path: "/keys",
        component: MemberKeysPage,
      }),
      createRoute({
        getParentRoute: () => scopeRoute,
        path: "/members",
        component: MembersPage,
      }),
    )
  }

  if (meta.bindings) {
    children.push(
      createRoute({
        getParentRoute: () => scopeRoute,
        path: "/bindings",
        component: BindingsPage,
      }),
    )
  }

  if (meta.serviceAccounts) {
    children.push(
      createRoute({
        getParentRoute: () => scopeRoute,
        path: "/service-accounts",
        component: ServiceAccountsPage,
      }),
    )
  }

  if (meta.invites) {
    children.push(
      createRoute({
        getParentRoute: () => scopeRoute,
        path: "/invites",
        component: InvitesPage,
      }),
    )
  }

  children.push(
    createRoute({
      getParentRoute: () => scopeRoute,
      path: "/audit-events",
      component: AuditPage,
    }),
    createRoute({
      getParentRoute: () => scopeRoute,
      path: "/settings",
      component: SettingsPage,
    }),
  )

  if (index + 1 < CHAIN.length) {
    children.push(buildKindRoute(scopeRoute, index + 1, fullPattern))
  }

  return scopeRoute.addChildren(children)
}

const routeTree = rootRoute.addChildren([
  indexRoute,
  loginRoute,
  callbackRoute,
  userRoute,
  userKeysRoute,
  rootsRoute,
  buildKindRoute(rootRoute, 0, ""),
])

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
})

declare module "@tanstack/solid-router" {
  interface Register {
    router: typeof router
  }
}
