// Plat5 identity, as routed by the operator gateway: its own paths, by id.
// Shapes: plat5 docs/reference/api/identity.md#shapes. Ids are lowercase ULIDs.

export type MemberType = "user" | "service_account"

export type NodeStatus = "active" | "deleted" | "purged"

export type Ancestor = {
  id: string
  kind: string
  /** `null` once freed, as on the node. */
  slug: string | null
  display_name: string
}

/** An organization, a project, or any other kind. `ancestors` is root first, without the node. */
export type Node = {
  id: string
  kind: string
  parent_id: string | null
  root_id: string
  /** `null` once freed: on a purged node below a root, and on a root whose slug was released. */
  slug: string | null
  display_name: string
  status: NodeStatus
  deleted_at: string | null
  /** When a deleted node is purged; it can be restored until then. */
  purge_after: string | null
  created_at: string
  updated_at: string
  ancestors: Ancestor[]
}

/** Opaque rate-limit tier sub-resource on a root (`GET`/`PATCH /nodes/{root_id}/rate-limit-tier`). */
export type RateLimitTier = {
  rate_limit_tier: string | null
}

/** Whether the console offers writes to this node and what hangs off it: its name,
 *  children, bindings, members, service accounts and their keys, and invites. A purged
 *  node is read-only, and identity answers 409 `NODE_PURGED`; its deletes, which would
 *  change nothing, aren't offered either. Releasing a purged root's slug is the one write it takes. */
export function writable(node: Node): boolean {
  return node.status !== "purged"
}

/** A role for a member or group on one node. `inherited` when it sits on an ancestor. */
export type Binding = {
  id: string
  member_id: string | null
  group_id: string | null
  node_id: string
  role: string
  inherited: boolean
  expires_at: string | null
  created_at: string
  updated_at: string
}

/** What a member holds on a node (`GET /nodes/{node_id}/memberships/{member_id}`).
 *  `bindings` and `permissions` are omitted in external `authorizer` mode. `*` is every permission. */
export type Membership = {
  member_id: string
  status: Member["status"]
  bindings?: Binding[]
  permissions?: string[]
}

/** A user's or service account's presence in one tree. `name` is null for a user who hasn't signed in. */
export type Member = {
  id: string
  type: MemberType
  name: string | null
  email: string | null
  status: "active" | "suspended" | "removed"
}

/** A flat collection of active members within one tree (`GET /nodes/{root_id}/groups`). */
export type Group = {
  id: string
  name: string
  root_id: string
  created_at: string
  updated_at: string
}

/** A root's security policy (`GET /nodes/{root_id}/security-policy`). */
export type SecurityPolicy = {
  allow_personal_keys: boolean
  allow_member_keys: boolean
  allow_service_account_keys: boolean
  allowed_cidrs: string[]
  required_idp_claims: Record<string, string[]>
  updated_at: string | null
}

/** A person, by user id. */
export type User = {
  id: string
  name: string | null
  email: string | null
  status: "active" | "suspended"
}

/** An IdP issuer/subject link bound to a user (`GET /users/{user_id}/idp-links`). */
export type IdPLink = {
  issuer: string
  subject: string
  created_at: string
}

/** A role bindable at a node (predefined config role or root custom role), with resolved permissions. */
export type Role = {
  id: string
  display_name?: string
  description?: string
  source?: "predefined" | "custom"
  bindable_at?: string[]
  permissions: string[]
}

export type RolesList = {
  roles: Role[]
  creator_role: string
}

/** `id` is its member id; `node_id` is the node it belongs to. */
export type ServiceAccount = {
  id: string
  name: string
  node_id: string
  created_at: string
  updated_at: string
}

export type Key = {
  id: string
  name: string
  key_prefix: string
  allowed_cidrs?: string[]
  allowed_permissions?: string[]
  allowed_roots?: string[]
  expires_at?: string | null
  created_at: string
  revoked_at: string | null
}

export type Grant = {
  node_id: string
  role: string
}

export type InviteStatus = "active" | "redeemed" | "revoked" | "expired"

export type Invite = {
  id: string
  root_id: string
  email: string | null
  role: string | null
  grants: Grant[]
  /** null: unlimited. */
  max_uses: number | null
  use_count: number
  status: InviteStatus
  expires_at: string
  token_prefix: string
  created_at: string
}
