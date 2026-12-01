// The deployment's kinds, rendered from plat5.yml: each kind's parent, and what its
// nodes are called here. Update this map if you change kinds in plat5.yml later.

export const KINDS: Record<string, { parent: string | null; plural: string }> = {
[[- range .Kinds]]
  "[[.Name]]": { parent: [[if .Parent]]"[[.Parent]]"[[else]]null[[end]], plural: "[[.Plural]]" },
[[- end]]
}

/** Whether Plat5 manages role bindings and roles (true whenever `roles` is configured in `plat5.yml`). */
export const MANAGES_ROLES = [[.ManagesRoles]]

/** Whether an external AuthZEN authorizer evaluates permissions (`authorizer:` in `plat5.yml`). */
export const HAS_AUTHORIZER = [[.HasAuthorizer]]

/** The kinds with no parent: the roots of trees. */
export const rootKinds = Object.keys(KINDS).filter((k) => KINDS[k]!.parent === null)

/** The kinds whose parent is this kind. */
export function childKinds(kind: string): string[] {
  return Object.keys(KINDS).filter((k) => KINDS[k]!.parent === kind)
}

/** What nodes of a kind are called: "Projects". Falls back to the kind name if unknown. */
export function plural(kind: string): string {
  return KINDS[kind]?.plural ?? kind
}
