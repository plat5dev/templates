import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/solid/popover"
import { useQuery } from "@tanstack/solid-query"
import { Link, useLocation, useNavigate } from "@tanstack/solid-router"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { api } from "../api/endpoints"
import { getKind, isRoot, nodePath, type Level } from "../api/tree"
import type { Node } from "../api/types"
import { listPath } from "../org/layoutChecks"
import type { NodeView } from "../org/nodeView"
import { ErrorAlert } from "./ErrorAlert"
import { Icon } from "./icons"
import { Input } from "./ui/Field"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "./ui/Menu"

/** Past this many siblings, a switcher shows a search box. */
const SEARCH_OVER = 8

/**
 * Sticky scope breadcrumb: `Acme ▾ / Web ▾`. Route checks alone decide each part:
 * a level's name links to its overview where allowed, and `▾` switches between siblings.
 * At small widths, ancestor levels collapse into an overflow `…` menu.
 */
export function ScopeBar(props: {
  chain: Level[]
  views: (NodeView | null)[]
  allowed: Record<string, boolean>
}) {
  const levels = createMemo(() => {
    const loaded = props.views.filter((v): v is NodeView => v !== null)
    const here = loaded[loaded.length - 1]
    const named = here?.node ? [...here.node.ancestors, here.node] : []
    return props.chain.map((level, i) => ({
      ...level,
      name: named[i]?.display_name ?? props.views[i]?.name ?? level.slug,
      linked: props.allowed[`overview:${i}`] === true,
      switchable: props.allowed[`list:${i}`] === true,
      overview: `${level.path}/${getKind(level.kind).home}`,
    }))
  })

  const current = () => levels().length - 1
  const above = () => levels().slice(0, current())

  return (
    <nav class="flex min-w-0 items-center gap-1 text-sm" aria-label="Where you are">
      <Show when={above().length > 0}>
        <div class="sm:hidden">
          <Menu>
            <MenuTrigger
              aria-label="Levels above"
              class="inline-grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-text cursor-pointer"
            >
              …
            </MenuTrigger>
            <MenuContent align="start">
              <For each={above()}>
                {(level) => (
                  <Show
                    when={level.linked}
                    fallback={
                      <MenuItem disabled>
                        <span class="truncate">{level.name}</span>
                        <span class="ms-auto font-mono text-[0.6875rem] text-muted">
                          {getKind(level.kind).label}
                        </span>
                      </MenuItem>
                    }
                  >
                    <MenuItem
                      render={(itemProps) => (
                        <Link {...itemProps} to={level.overview as never}>
                          <span class="truncate">{level.name}</span>
                          <span class="ms-auto font-mono text-[0.6875rem] text-muted">
                            {getKind(level.kind).label}
                          </span>
                        </Link>
                      )}
                    />
                  </Show>
                )}
              </For>
            </MenuContent>
          </Menu>
        </div>
      </Show>

      <For each={levels()}>
        {(level, i) => {
          const isCurrent = () => i() === current()
          return (
            <>
              <Show when={i() > 0}>
                <span
                  aria-hidden="true"
                  class={["px-0.5 text-rule-strong select-none", isCurrent() ? "" : "hidden sm:inline"]}
                >
                  /
                </span>
              </Show>
              <span
                class={[
                  "inline-flex min-w-0 max-w-full items-center gap-0.5 rounded-md",
                  isCurrent() ? "" : "hidden sm:inline-flex",
                ]}
              >
                <Show
                  when={level.linked}
                  fallback={
                    <span class="max-w-48 truncate px-1.5 py-1 text-muted">{level.name}</span>
                  }
                >
                  <Link
                    to={level.overview as never}
                    class="max-w-48 truncate rounded-md px-1.5 py-1 font-medium text-text no-underline transition-colors hover:bg-surface-2"
                  >
                    {level.name}
                  </Link>
                </Show>
                <Show when={level.switchable}>
                  <LevelSwitcher chain={props.chain} at={i()} allowed={props.allowed} />
                </Show>
              </span>
            </>
          )
        }}
      </For>
    </nav>
  )
}

function LevelSwitcher(props: { chain: Level[]; at: number; allowed: Record<string, boolean> }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [open, setOpen] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const [switchError, setSwitchError] = createSignal<unknown>(null)

  const level = () => props.chain[props.at]!
  const kindMeta = () => getKind(level().kind)
  const root = () => isRoot(level().kind)
  const list = () => listPath(props.chain, props.at)

  const siblingsQuery = useQuery<Node[]>(() => {
    const isRootLevel = root()
    const l = level()
    const col = kindMeta().collection
    const parentPath = isRootLevel ? null : props.chain[props.at - 1]!.path
    return {
      queryKey: isRootLevel ? ["user", "nodes", { kind: l.kind, deleted: false }] : ["children", parentPath, col, { deleted: false }],
      queryFn: () => (isRootLevel ? api.listMyNodes(l.kind) : api.listChildren(parentPath!, col)),
      enabled: open(),
    }
  })

  const filtered = createMemo(() => {
    if (!siblingsQuery.isSuccess) return []
    const q = query().trim().toLowerCase()
    if (!q) return siblingsQuery.data
    return siblingsQuery.data.filter(
      (s) => s.display_name.toLowerCase().includes(q) || s.slug.toLowerCase().includes(q),
    )
  })

  async function resolveTarget(sibling: Node): Promise<string> {
    let path = nodePath(sibling)
    for (const below of props.chain.slice(props.at + 1)) {
      const same = (await api.listChildren(path, getKind(below.kind).collection)).find(
        (c) => c.slug === below.slug,
      )
      if (!same) return `${nodePath(sibling)}/${kindMeta().home}`
      path = nodePath(same)
    }
    return path + location().pathname.slice(props.chain[props.chain.length - 1]!.path.length)
  }

  async function pick(sibling: Node) {
    if (sibling.slug === level().slug) {
      setOpen(false)
      return
    }
    setSwitchError(null)
    try {
      const to = await resolveTarget(sibling)
      setOpen(false)
      void navigate({ to: to as never })
    } catch (err) {
      setSwitchError(err)
    }
  }

  return (
    <Popover
      open={open()}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setQuery("")
          setSwitchError(null)
        }
      }}
    >
      <PopoverTrigger
        aria-label={`Switch ${kindMeta().label.toLowerCase()}`}
        class="inline-grid h-6 w-6 place-items-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-text data-open:bg-surface-2 data-open:text-text cursor-pointer"
      >
        <Icon name="chevronDown" class="h-3.5 w-3.5" />
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={6}
        class="z-50 w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-rule bg-surface p-1.5 text-text shadow-pop origin-(--transform-origin) transition-[opacity,scale] duration-120 data-starting-style:scale-97 data-starting-style:opacity-0 data-ending-style:scale-97 data-ending-style:opacity-0"
      >
        <div class="space-y-1.5">
          <div class="px-2 pt-1 font-mono text-[0.6875rem] font-medium text-muted">
            {kindMeta().plural}
          </div>

          <ErrorAlert error={switchError()} onDismiss={() => setSwitchError(null)} />
          <Show when={siblingsQuery.isError}>
            <ErrorAlert error={siblingsQuery.error} />
          </Show>

          <Show when={siblingsQuery.isSuccess && siblingsQuery.data.length > SEARCH_OVER}>
            <Input
              type="search"
              size="sm"
              value={query()}
              onValueChange={setQuery}
              placeholder={`Search ${kindMeta().plural.toLowerCase()}…`}
              aria-label={`Search ${kindMeta().plural.toLowerCase()}`}
            />
          </Show>

          <div class="max-h-60 space-y-0.5 overflow-y-auto">
            <Switch>
              <Match when={siblingsQuery.isPending}>
                <div class="px-2 py-2 text-xs text-muted">Loading…</div>
              </Match>
              <Match when={siblingsQuery.isSuccess}>
                <For
                  each={filtered()}
                  fallback={
                    <div class="px-2 py-2 text-xs text-muted">
                      {query().trim() ? "None match" : "None you can see"}
                    </div>
                  }
                >
                  {(s) => {
                    const active = () => s.slug === level().slug
                    return (
                      <button
                        type="button"
                        aria-current={active() ? "true" : undefined}
                        onClick={() => void pick(s)}
                        class={[
                          "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-surface-2 hover:text-text cursor-pointer",
                          active() ? "bg-surface-2/70 font-medium text-text" : "text-text-2",
                        ]}
                      >
                        <span class="truncate">{s.display_name}</span>
                        <Show when={active()}>
                          <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                        </Show>
                      </button>
                    )
                  }}
                </For>
              </Match>
            </Switch>
          </div>

          <Show when={props.allowed[`create:${props.at}`] || props.allowed[`list:${props.at}`]}>
            <div class="h-px bg-rule" />
            <div class="space-y-0.5">
              <Show when={props.allowed[`create:${props.at}`]}>
                <Link
                  to={list() as never}
                  hash="create"
                  onClick={() => setOpen(false)}
                  class="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-text-2 no-underline transition-colors hover:bg-surface-2 hover:text-text"
                >
                  <Icon name="plus" class="h-3.5 w-3.5 text-muted" />
                  Create {kindMeta().label.toLowerCase()}
                </Link>
              </Show>
              <Show when={props.allowed[`list:${props.at}`]}>
                <Link
                  to={list() as never}
                  onClick={() => setOpen(false)}
                  class="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-text-2 no-underline transition-colors hover:bg-surface-2 hover:text-text"
                >
                  View all {kindMeta().plural.toLowerCase()}
                </Link>
              </Show>
            </div>
          </Show>
        </div>
      </PopoverContent>
    </Popover>
  )
}
