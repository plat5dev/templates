import type { Ancestor, Node } from "./types"

export type KindName = string

export type Kind = {
  /** The kind's collection in the path: `/orgs/{organization}`, `/projects/{project}`. */
  collection: string
  parent: KindName | null
  /** The kind below it, or null at the bottom of the tree. */
  child: KindName | null
  /** The page a node opens on: its children, or at the bottom, bindings/members/settings (or your own app page). */
  home: string
  /** Display names, singular and plural. */
  label: string
  plural: string
  /** Whether service accounts belong at this kind. */
  serviceAccounts: boolean
  /** Whether people are invited at this kind. */
  invites: boolean
  /** Whether roles are given here (`POST …/bindings`). */
  bindings: boolean
}

/** Whether Plat5 manages role bindings and roles (true whenever `roles` is configured in `plat5.yml`). */
export const MANAGES_ROLES = [[.ManagesRoles]]

/** Whether an external AuthZEN authorizer evaluates permissions (`authorizer:` in `plat5.yml`). */
export const HAS_AUTHORIZER = [[.HasAuthorizer]]

/**
 * The deployment's kinds, rendered from `plat5.yml`, and how this console shows each.
 * Console paths mirror the gateway's paths, by slug.
 */
export const KINDS: Record<string, Kind> = {
[[- range .Kinds]]
  "[[.Name]]": {
    collection: "[[.Collection]]",
    parent: [[if .Parent]]"[[.Parent]]"[[else]]null[[end]],
    child: [[if .Child]]"[[.Child]]"[[else]]null[[end]],
    home: "[[if .ChildCollection]][[.ChildCollection]][[else if $.ManagesRoles]]bindings[[else if .IsRoot]]members[[else]]settings[[end]]",
    label: "[[.Label]]",
    plural: "[[.Plural]]",
    serviceAccounts: true,
    invites: [[.IsRoot]],
    bindings: [[$.ManagesRoles]],
  },
[[- end]]
}

/** The kinds root first, rendered from `plat5.yml`. */
export const CHAIN: KindName[] = [
[[- range .Kinds]]
  "[[.Name]]",
[[- end]]
]

export const ROOT_KIND: KindName = CHAIN[0]!
export const ROOT_COLLECTION: string = KINDS[ROOT_KIND]!.collection
export const ROOT_PATH = `/${ROOT_COLLECTION}`

export function getKind(kind: string): Kind {
  const k = KINDS[kind]
  if (!k) throw new Error(`Unknown node kind: ${kind}`)
  return k
}

export function isRoot(kind: string): boolean {
  return getKind(kind).parent === null
}

function segment(n: Ancestor | Node): string {
  return `/${getKind(n.kind).collection}/${n.slug}`
}

/** A node's path from its chain: `/orgs/acme/projects/web`. */
export function nodePath(node: Node): string {
  return node.ancestors.map(segment).join("") + segment(node)
}

/** Where a node opens in this app. */
export function nodeHome(node: Node): string {
  return `${nodePath(node)}/${getKind(node.kind).home}`
}

/**
 * Gateway GET path that gates opening a node's home page.
 * `settings` is client-only: gated by `/membership` on the root (always live),
 * `/membership/bindings` on child kinds when Plat5 manages roles, otherwise `GET ${path}`.
 */
export function nodeHomeCheck(path: string, kind: KindName): string {
  const home = getKind(kind).home
  if (home === "settings") {
    if (isRoot(kind)) return `${path}/membership`
    return MANAGES_ROLES ? `${path}/membership/bindings` : path
  }
  return `${path}/${home}`
}

/** A node a path names: its kind, slug and path. */
export type Level = { kind: KindName; slug: string; path: string }

/** The nodes a path names, root first. */
export function chainFromPath(pathname: string): Level[] {
  const parts = pathname.split("/").filter(Boolean)
  const out: Level[] = []
  let path = ""
  for (const [i, kind] of CHAIN.entries()) {
    const collection = KINDS[kind]!.collection
    if (parts[i * 2] !== collection || !parts[i * 2 + 1]) break
    path += `/${collection}/${parts[i * 2 + 1]}`
    out.push({ kind, slug: parts[i * 2 + 1]!, path })
  }
  return out
}
