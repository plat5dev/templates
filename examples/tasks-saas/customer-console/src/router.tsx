import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
} from "@tanstack/solid-router"
import { AuthProvider } from "./auth/AuthContext"
import { Layout } from "./components/Layout"
import { RequireAuth } from "./components/RequireAuth"
import { AppOverlays } from "./components/ui/overlays"
import { LearnPage } from "./learn/LearnPage"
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
import { TasksPage } from "./pages/TasksPage"
import { UserKeysPage } from "./pages/UserKeysPage"
import { UserPage } from "./pages/UserPage"

// Paths mirror the gateway's, by slug:
//   /user, /user/keys
//   /orgs/$organization/...
//   /orgs/$organization/projects/$project/...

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
  validateSearch: (search: Record<string, unknown>): { from?: string; invite?: string } => ({
    from: typeof search.from === "string" ? search.from : undefined,
    invite: typeof search.invite === "string" ? search.invite : undefined,
  }),
  component: LoginPage,
})

const callbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/callback",
  component: CallbackPage,
})

const learnRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/learn",
  component: LearnPage,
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

const orgsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/orgs",
  component: () => (
    <RequireAuth>
      <OrgsPage />
    </RequireAuth>
  ),
})

// Organization scope: /orgs/$organization/...
const orgRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/orgs/$organization",
  component: function OrgScopeRoute() {
    const params = orgRoute.useParams()
    return (
      <RequireAuth>
        <NodeScope kind="organization" slug={params().organization} />
      </RequireAuth>
    )
  },
})

const orgIndexRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/",
  component: function OrgIndexRoute() {
    const params = orgRoute.useParams()
    return <Navigate to="/orgs/$organization/projects" params={{ organization: params().organization }} replace />
  },
})

const orgProjectsRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/projects",
  component: () => <ChildrenPage kind="project" />,
})

const orgMembersRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/members",
  component: MembersPage,
})

const orgBindingsRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/bindings",
  component: BindingsPage,
})

const orgKeysRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/keys",
  component: MemberKeysPage,
})

const orgServiceAccountsRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/service-accounts",
  component: ServiceAccountsPage,
})

const orgInvitesRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/invites",
  component: InvitesPage,
})

const orgAuditRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/audit-events",
  component: AuditPage,
})

const orgSettingsRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/settings",
  component: SettingsPage,
})

// Project scope: /orgs/$organization/projects/$project/...
const projectRoute = createRoute({
  getParentRoute: () => orgRoute,
  path: "/projects/$project",
  component: function ProjectScopeRoute() {
    const params = projectRoute.useParams()
    return <NodeScope kind="project" slug={params().project} />
  },
})

const projectIndexRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/",
  component: function ProjectIndexRoute() {
    const params = projectRoute.useParams()
    return (
      <Navigate
        to="/orgs/$organization/projects/$project/tasks"
        params={{ organization: params().organization, project: params().project }}
        replace
      />
    )
  },
})

const projectTasksRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/tasks",
  component: TasksPage,
})

const projectBindingsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/bindings",
  component: BindingsPage,
})

const projectServiceAccountsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/service-accounts",
  component: ServiceAccountsPage,
})

const projectAuditRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/audit-events",
  component: AuditPage,
})

const projectSettingsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/settings",
  component: SettingsPage,
})

const routeTree = rootRoute.addChildren([
  indexRoute,
  loginRoute,
  callbackRoute,
  learnRoute,
  userRoute,
  userKeysRoute,
  orgsRoute,
  orgRoute.addChildren([
    orgIndexRoute,
    orgProjectsRoute,
    orgKeysRoute,
    orgMembersRoute,
    orgBindingsRoute,
    orgServiceAccountsRoute,
    orgInvitesRoute,
    orgAuditRoute,
    orgSettingsRoute,
    projectRoute.addChildren([
      projectIndexRoute,
      projectTasksRoute,
      projectBindingsRoute,
      projectServiceAccountsRoute,
      projectAuditRoute,
      projectSettingsRoute,
    ]),
  ]),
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
