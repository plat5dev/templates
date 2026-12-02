import { Link, Outlet, useLocation } from "@tanstack/solid-router"
import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { chainFromPath, getKind, type Level } from "../api/tree"
import { APP_NODE_PAGES } from "../appPages"
import { useAuth } from "../auth/AuthContext"
import { rememberScope } from "../org/lastScope"
import { profileChecks, scopeChecks } from "../org/layoutChecks"
import { ReportContext, ScopeAnswersContext, type NodeView } from "../org/nodeView"
import { NavChecksContext, type NavChecks, type RouteCheck } from "../org/routeChecks"
import { applyTheme, loadTheme, type Theme } from "../theme"
import { Icon, type IconName } from "./icons"
import { ProfileMenu } from "./ProfileMenu"
import { ScopeBar } from "./ScopeBar"
import { Button } from "./ui/Button"
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle, DrawerTrigger } from "./ui/Drawer"
import { toast } from "./ui/overlays"
import { SegmentedControl, SegmentedControlItem } from "./ui/SegmentedControl"
import { Wordmark } from "./Wordmark"

type NavItem = {
  key: string
  to: string
  icon: IconName
  label: string
  group: "workspace" | "admin"
  exact?: boolean
  check: RouteCheck
}

function nodePages(level: Level): NavItem[] {
  const k = getKind(level.kind)
  const at = level.path
  const get = (path: string): RouteCheck => ({ method: "GET", path })

  const appPages: NavItem[] = APP_NODE_PAGES.filter((p) => p.kind === level.kind).map((p) => ({
    key: `app:${p.path}`,
    to: `${at}/${p.path}`,
    icon: p.icon,
    label: p.label,
    group: "workspace",
    check: p.check(at),
  }))

  const pages: (NavItem | false)[] = [
    ...appPages,
    k.child !== null && {
      key: "children",
      to: `${at}/${getKind(k.child).collection}`,
      icon: "projects",
      label: getKind(k.child).plural,
      group: "workspace",
      exact: true,
      check: get(`${at}/${getKind(k.child).collection}`),
    },
    k.parent === null && {
      key: "keys",
      to: `${at}/keys`,
      icon: "keys",
      label: "API keys",
      group: "workspace",
      check: get(`${at}/membership/keys`),
    },
    k.parent === null && {
      key: "members",
      to: `${at}/members`,
      icon: "members",
      label: "Members",
      group: "admin",
      check: get(`${at}/members`),
    },
    k.bindings && {
      key: "bindings",
      to: `${at}/bindings`,
      icon: "access",
      label: "Access",
      group: "admin",
      check: get(`${at}/bindings`),
    },
    k.serviceAccounts && {
      key: "service-accounts",
      to: `${at}/service-accounts`,
      icon: "bots",
      label: "Service accounts",
      group: "admin",
      check: get(`${at}/service-accounts`),
    },
    k.invites && {
      key: "invites",
      to: `${at}/invites`,
      icon: "invites",
      label: "Invites",
      group: "admin",
      check: get(`${at}/invites`),
    },
    {
      key: "audit-events",
      to: `${at}/audit-events`,
      icon: "audit",
      label: "Audit log",
      group: "admin",
      check: get(`${at}/audit-events`),
    },
    {
      key: "settings",
      to: `${at}/settings`,
      icon: "settings",
      label: "Settings",
      group: "admin",
      check: get(`${at}/membership/bindings`),
    },
  ]

  return pages.filter((p): p is NavItem => p !== false)
}

export function Layout() {
  const { authenticated, login, ready } = useAuth()
  const location = useLocation()
  const [drawerOpen, setDrawerOpen] = createSignal(false)

  // Close mobile drawer on route navigation.
  createEffect(
    () => location().pathname,
    () => {
      setDrawerOpen(false)
    },
  )

  // Each level in view, as NodeScope reports it.
  const [reported, setReported] = createSignal<(NodeView | null)[]>([])
  const report = (depth: number, view: NodeView | null) => {
    setReported((prev) => {
      const next = [...prev]
      next[depth] = view
      return next
    })
  }

  const chain = createMemo(() => chainFromPath(location().pathname))
  const views = createMemo(() => {
    const rep = reported()
    return chain().map((level, i) => (rep[i]?.path === level.path ? rep[i]! : null))
  })
  const here = createMemo(() => chain()[chain().length - 1])
  const hereView = createMemo(() => views()[views().length - 1])

  // Layout link answers from each page's POST /access/routes batch.
  const [navAllowed, setNavAllowed] = createSignal<{
    path: string
    allowed: Record<string, boolean>
  } | null>(null)
  const [youAllowed, setYouAllowed] = createSignal<Record<string, boolean>>({})

  const answerNav = (
    path: string | null,
    node: Record<string, boolean>,
    you: Record<string, boolean>,
  ) => {
    if (path !== null && Object.keys(node).length > 0) {
      setNavAllowed((prev) => ({
        path,
        allowed: prev?.path === path ? { ...prev.allowed, ...node } : node,
      }))
    }
    if (Object.keys(you).length > 0) {
      setYouAllowed((prev) => ({ ...prev, ...you }))
    }
  }

  const navChecks = createMemo<NavChecks>(() => {
    const levels = chain()
    const at = levels[levels.length - 1]
    const node: Record<string, RouteCheck> = {}
    if (at) {
      for (const p of nodePages(at)) node[`page:${p.key}`] = p.check
      for (const [k, c] of Object.entries(scopeChecks(levels))) node[`scope:${k}`] = c
    }
    return { path: at?.path ?? null, node, you: profileChecks, answer: answerNav }
  })

  const nodeAllowed = createMemo(() => {
    const h = here()
    const cached = navAllowed()
    return h && cached?.path === h.path ? cached.allowed : {}
  })

  const scopeAnswers = createMemo(() => {
    const out: Record<string, boolean> = {}
    for (const [k, v] of Object.entries(nodeAllowed())) {
      if (k.startsWith("scope:")) out[k.slice(6)] = v
    }
    return out
  })

  const pageAnswers = createMemo(() => {
    const out: Record<string, boolean> = {}
    for (const [k, v] of Object.entries(nodeAllowed())) {
      if (k.startsWith("page:")) out[k.slice(5)] = v
    }
    return out
  })

  // Remember the innermost readable node for `/` landing.
  createEffect(
    () => hereView(),
    (v) => {
      if (v?.node) rememberScope(v.path)
    },
  )

  function SidebarBody(props: { hideBrand?: boolean }) {
    return (
      <div class="flex h-full flex-col gap-5 p-3">
        <Show when={!props.hideBrand}>
          <div class="flex items-center justify-between px-2 pt-1">
            <Brand />
          </div>
        </Show>

        <div class="flex-1 space-y-5 overflow-y-auto">
          <Show when={authenticated()}>
            <Show
              when={here()}
              fallback={
                <nav aria-label="Organizations" class="space-y-0.5">
                  <NavLinkItem to="/orgs" icon="orgs" exact>
                    Organizations
                  </NavLinkItem>
                </nav>
              }
            >
              {(level) => <NodeNav here={level()} allowed={pageAnswers()} />}
            </Show>
          </Show>
        </div>

        <div class="space-y-3 border-t border-rule pt-3">
          <nav aria-label="Learn" class="space-y-0.5">
            <NavLinkItem to="/learn" icon="help">
              How it works
            </NavLinkItem>
          </nav>

          <ThemeSwitch />

          <Show when={ready()}>
            <Show
              when={authenticated()}
              fallback={
                <Button
                  variant="primary"
                  size="sm"
                  block
                  onClick={() =>
                    void login("/").catch((e: unknown) => {
                      toast.error(e instanceof Error ? e.message : String(e))
                    })
                  }
                >
                  Sign in
                </Button>
              }
            >
              <ProfileMenu allowed={youAllowed()} />
            </Show>
          </Show>
        </div>
      </div>
    )
  }

  return (
    <div class="min-h-full lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      {/* Desktop sidebar */}
      <aside class="hidden lg:sticky lg:top-0 lg:block lg:h-dvh lg:border-r lg:border-rule lg:bg-surface">
        <SidebarBody />
      </aside>

      {/* Mobile top bar + Drawer */}
      <div class="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-rule bg-surface px-4 py-2.5 lg:hidden">
        <Brand />
        <Drawer side="left" open={drawerOpen()} onOpenChange={setDrawerOpen}>
          <DrawerTrigger
            aria-label="Open navigation"
            class="inline-grid h-8 w-8 place-items-center rounded-md border border-rule bg-bg text-text cursor-pointer"
          >
            <Icon name="menu" />
          </DrawerTrigger>
          <DrawerBackdrop />
          <DrawerContent>
            <div class="flex items-center justify-between border-b border-rule px-4 py-3">
              <DrawerTitle class="sr-only">Navigation</DrawerTitle>
              <Brand />
              <DrawerClose
                aria-label="Close navigation"
                class="inline-grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-text cursor-pointer"
              >
                ×
              </DrawerClose>
            </div>
            <div class="min-h-0 flex-1 overflow-y-auto">
              <SidebarBody hideBrand />
            </div>
          </DrawerContent>
        </Drawer>
      </div>

      {/* Main pane */}
      <div class="flex min-w-0 flex-col">
        <Show when={authenticated() && chain().length > 0}>
          <div class="sticky top-[53px] z-20 border-b border-rule bg-bg/90 px-4 py-2.5 backdrop-blur-sm sm:px-8 lg:top-0">
            <div class="mx-auto max-w-5xl">
              <ScopeBar chain={chain()} views={views()} allowed={scopeAnswers()} />
            </div>
          </div>
        </Show>

        <main class="min-w-0 flex-1 px-4 py-6 sm:px-8 sm:py-8">
          <div class="mx-auto max-w-5xl space-y-6">
            <ReportContext value={report}>
              <ScopeAnswersContext value={scopeAnswers}>
                <NavChecksContext value={navChecks}>
                  <Outlet />
                </NavChecksContext>
              </ScopeAnswersContext>
            </ReportContext>
          </div>
        </main>
      </div>
    </div>
  )
}

function NodeNav(props: { here: Level; allowed: Record<string, boolean> }) {
  const allowedPages = createMemo(() => nodePages(props.here).filter((p) => props.allowed[p.key]))
  const workspacePages = createMemo(() => allowedPages().filter((p) => p.group === "workspace"))
  const adminPages = createMemo(() => allowedPages().filter((p) => p.group === "admin"))

  return (
    <div class="space-y-5">
      <Show when={workspacePages().length > 0}>
        <nav aria-label="Workspace" class="space-y-0.5">
          <h2 class="px-2 pb-1 font-mono text-[0.6875rem] font-medium text-muted">
            {props.here.kind}
          </h2>
          <For each={workspacePages()}>
            {(p) => (
              <NavLinkItem to={p.to} icon={p.icon} exact={p.exact}>
                {p.label}
              </NavLinkItem>
            )}
          </For>
        </nav>
      </Show>

      <Show when={adminPages().length > 0}>
        <nav aria-label="Administration" class="space-y-0.5">
          <h2 class="px-2 pb-1 font-mono text-[0.6875rem] font-medium text-muted">
            administration
          </h2>
          <For each={adminPages()}>
            {(p) => (
              <NavLinkItem to={p.to} icon={p.icon} exact={p.exact}>
                {p.label}
              </NavLinkItem>
            )}
          </For>
        </nav>
      </Show>
    </div>
  )
}

function Brand() {
  return (
    <Link to="/orgs" class="inline-flex items-center gap-2 text-text no-underline" aria-label="Your organizations">
      <Wordmark />
      <span class="rounded border border-accent px-1.5 py-0.5 font-mono text-[0.6875rem] font-medium leading-none text-accent-text">
        starter
      </span>
    </Link>
  )
}

function NavLinkItem(props: { to: string; icon: IconName; exact?: boolean; children: string }) {
  return (
    <Link
      to={props.to as never}
      activeOptions={{ exact: props.exact }}
      class="relative flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-text-2 no-underline transition-colors hover:bg-surface-2 hover:text-text"
      activeProps={{
        class:
          "bg-surface-2 font-medium text-text before:absolute before:inset-y-1.5 before:-left-3 before:w-[3px] before:rounded-r before:bg-accent",
      }}
    >
      <Icon name={props.icon} />
      <span class="truncate">{props.children}</span>
    </Link>
  )
}

function ThemeSwitch() {
  const [theme, setTheme] = createSignal<Theme>(loadTheme())
  return (
    <div class="px-1">
      <SegmentedControl
        aria-label="Theme"
        value={theme()}
        onValueChange={(next) => {
          if (next === "system" || next === "light" || next === "dark") {
            applyTheme(next)
            setTheme(next)
          }
        }}
        class="grid w-full grid-cols-3"
      >
        <SegmentedControlItem value="system">System</SegmentedControlItem>
        <SegmentedControlItem value="light">Light</SegmentedControlItem>
        <SegmentedControlItem value="dark">Dark</SegmentedControlItem>
      </SegmentedControl>
    </div>
  )
}
