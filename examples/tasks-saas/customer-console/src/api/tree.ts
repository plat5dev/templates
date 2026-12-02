import type { Ancestor, Node } from "./types"

export type KindName = "organization" | "project"

export type Kind = {
  /** The kind's collection in the path: `/orgs/{organization}`, `/projects/{project}`. */
  collection: string
  parent: KindName | null
  /** The kind below it, or null at the bottom of the tree. */
  child: KindName | null
  /** The page a node opens on: its children, or at the bottom, your API's tasks. */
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

/**
 * The deployment's kinds, as `plat5.yml` declares them (organization > project), and how
 * this app shows each. Console paths mirror the gateway's paths, by slug.
 */
export const KINDS: Record<KindName, Kind> = {
  organization: {
    collection: "orgs",
    parent: null,
    child: "project",
    home: "projects",
    label: "Organization",
    plural: "Organizations",
    serviceAccounts: true,
    invites: true,
    bindings: true,
  },
  project: {
    collection: "projects",
    parent: "organization",
    child: null,
    home: "tasks",
    label: "Project",
    plural: "Projects",
    serviceAccounts: true,
    invites: false,
    bindings: true,
  },
}

/** The kinds root first: organization, project. */
export const CHAIN: KindName[] = ["organization", "project"]

export function getKind(kind: string): Kind {
  const k = KINDS[kind as KindName]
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

/** Where a node opens in this app: its children, or a project's tasks. */
export function nodeHome(node: Node): string {
  return `${nodePath(node)}/${getKind(node.kind).home}`
}

/** Gateway GET path that gates opening a node's home page (`settings` is client-only, gated by `/membership/bindings`). */
export function nodeHomeCheck(path: string, kind: string): string {
  const home = getKind(kind).home
  return `${path}/${home === "settings" ? "membership/bindings" : home}`
}

/** A node a path names: its kind, slug and path. */
export type Level = { kind: KindName; slug: string; path: string }

/** The nodes a path names, root first: `/orgs/acme/projects/web/…` is the org, then the project. */
export function chainFromPath(pathname: string): Level[] {
  const parts = pathname.split("/").filter(Boolean)
  const out: Level[] = []
  let path = ""
  for (const [i, kind] of CHAIN.entries()) {
    const collection = KINDS[kind].collection
    if (parts[i * 2] !== collection || !parts[i * 2 + 1]) break
    path += `/${collection}/${parts[i * 2 + 1]}`
    out.push({ kind, slug: parts[i * 2 + 1]!, path })
  }
  return out
}
