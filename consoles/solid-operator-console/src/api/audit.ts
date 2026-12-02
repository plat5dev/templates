// The two audit logs this console reads through the operator gateway.
import type { MemberType } from "./identity"

/** Plat5's audit log: a node's (`GET /services/audit/nodes/{node_id}/audit-events`) or a person's
 *  (`GET /services/audit/users/{user_id}/audit-events`). */
export type AuditEvent = {
  id: string
  occurred_at: string
  source: "gateway" | "service"
  request_id: string | null
  action: string | null
  /** The chain's root. null on a user route or nodeless service event. */
  root_id: string | null
  nodes: { kind: string; id: string }[]
  actor: {
    type: "member" | "user" | "system" | "support"
    member_id: string | null
    /** Only in a person's own log. */
    user_id: string | null
    auth_type: "jwt" | "user_key" | "member_key" | "service_account_key" | null
    /** null for a JWT or non-key actor. */
    key_id: string | null
    ref: string | null
  }
  service: string
  method: string | null
  route: string | null
  params: Record<string, string>
  ip: string | null
  user_agent: string | null
  outcome: Outcome
  status: number | null
  details: Record<string, unknown> | null
  /** The id a create produced. */
  created_id: string | null
  /** On a user route, the chain and member the service named. */
  named_node_ids: string[]
  named_member_id: string | null
}

export type Outcome = "pending" | "rejected" | "responded" | "no_response" | "recorded"

/** The operator log (`GET /services/operator-audit/operator-audit-events`): what operators did through the
 *  operator gateway, this console included. */
export type OperatorAuditEvent = {
  id: string
  occurred_at: string
  request_id: string
  actor: { issuer: string; operator_id: string; email: string | null; client_id: string | null }
  acting_as: { member_id: string; type: MemberType } | null
  reason: string | null
  root_id: string | null
  nodes: { kind: string; id: string }[]
  service: string | null
  method: string
  route: string | null
  params: Record<string, string>
  /** Set when no route matched (unlisted path or unknown service). */
  path: string | null
  ip: string
  user_agent: string | null
  outcome: Outcome
  status: number | null
  response_bytes: number | null
  details: Record<string, unknown> | null
  created_id: string | null
}
