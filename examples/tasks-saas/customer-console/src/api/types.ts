// The shapes this app reads, from Plat5's identity and audit APIs and from your API.
// Ids are lowercase ULIDs: opaque strings here.

export type ApiErrorBody = {
  error: {
    type: string
    code: string
    message: string
    request_id: string | null
    details?: unknown
  }
}

export type MemberType = "user" | "service_account"

export type BindingSubjectType = MemberType | "group"

/** The signed-in person (`GET /user`). The name is seeded from the IdP's name claim while empty and editable by the user. */
export type User = {
  id: string
  name: string | null
  email: string | null
  status: "active" | "suspended"
}

/** This app's own data about the person, on your API (`/user/profile`). */
export type Profile = {
  user_id: string
  bio: string
  created_at: string
  updated_at: string
}

export type Ancestor = {
  id: string
  kind: string
  slug: string
  display_name: string
}

/** An organization, a project, or any other kind. `ancestors` is root first, without the node. */
export type Node = {
  id: string
  kind: string
  parent_id: string | null
  root_id: string
  slug: string
  display_name: string
  status: "active" | "deleted" | "purged"
  deleted_at: string | null
  /** When a deleted node is purged; it can be restored until then. */
  purge_after: string | null
  created_at: string
  updated_at: string
  ancestors: Ancestor[]
}

/** A role for a member or group on one node. `inherited` when it sits on an ancestor of the node listed. */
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

/** What the caller holds on a node (`GET …/membership/bindings`).
 *  `permissions` is omitted in external `authorizer` mode. `*` is every permission. */
export type Membership = {
  member_id: string
  status: Member["status"]
  bindings?: Binding[]
  permissions?: string[]
}

export type Member = {
  id: string
  type: MemberType
  name: string | null
  email: string | null
  status: "active" | "suspended" | "removed"
}

/** A role bindable at a node (predefined config role or root custom role), with its permissions resolved. */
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

/** The secret is on the create answer only. */
export type CreatedKey = Key & {
  key: string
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

/** The token is on the create answer only. */
export type CreatedInvite = Invite & {
  token: string
}

/** `role` and `grants` are omitted in external `authorizer` mode. `expires_in` is a duration: `8h`, `7d`. */
export type CreateInviteBody = {
  email?: string
  role?: string
  grants?: Grant[]
  /** Omitted: 1. null: unlimited. */
  max_uses?: number | null
  expires_in?: string
}

/** The person's member in the invite's tree, and the node the invite was for. */
export type Redeemed = {
  member_id: string
  node: Node
}

export type TaskStatus = "todo" | "in_progress" | "done"

/** Your API's task. `created_by` is the member id of whoever created it. */
export type Task = {
  id: string
  project_id: string
  title: string
  status: TaskStatus
  created_by: string
  created_at: string
  updated_at: string
}

/** One audited event: a node's log (`GET …/audit-events`) or the person's (`GET /user/audit-events`). */
export type AuditEvent = {
  id: string
  occurred_at: string
  source: "gateway" | "service"
  request_id: string | null
  action: string | null
  root_id: string | null
  nodes: { kind: string; id: string }[]
  actor: {
    type: "member" | "user" | "system" | "support"
    member_id: string | null
    user_id: string | null
    auth_type: "jwt" | "user_key" | "member_key" | "service_account_key" | null
    key_id: string | null
    ref: string | null
  }
  service: string
  method: string | null
  route: string | null
  params: Record<string, string>
  ip: string | null
  user_agent: string | null
  outcome: "pending" | "rejected" | "responded" | "no_response" | "recorded"
  status: number | null
  details: Record<string, unknown> | null
  created_id: string | null
  named_node_ids: string[]
  named_member_id: string | null
}
