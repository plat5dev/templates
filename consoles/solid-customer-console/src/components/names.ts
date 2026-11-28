import type { BindingPrincipal } from "../api/types"

/** A member's or group's display name. */
export function memberName(m: { name: string | null; principal: BindingPrincipal }): string {
  if (m.name) return m.name
  if (m.principal === "service_account") return "Service account"
  if (m.principal === "group") return "Unnamed group"
  return "Unnamed person"
}
