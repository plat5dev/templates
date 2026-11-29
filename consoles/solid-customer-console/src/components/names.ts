import type { BindingSubjectType } from "../api/types"

/** A member's or group's display name. */
export function memberName(m: { name: string | null; type: BindingSubjectType }): string {
  if (m.name) return m.name
  if (m.type === "service_account") return "Service account"
  if (m.type === "group") return "Unnamed group"
  return "Unnamed user"
}
