import { For, Show } from "solid-js"
import type { Membership } from "../api/types"
import { Badge } from "./ui/Badge"

/** The caller's roles on the node in view, from `GET …/membership`, and "Guest" for a guest. */
export function YourAccess(props: { membership: Membership }) {
  const external = () => props.membership.bindings === undefined
  const roles = () => [...new Set((props.membership.bindings ?? []).map((b) => b.role))]
  const guest = () => (props.membership.bindings ?? []).some((b) => b.guest)

  return (
    <span class="inline-flex flex-wrap items-center gap-1.5 align-middle">
      <Show
        when={!external()}
        fallback={<Badge variant="muted">external authorizer</Badge>}
      >
        <Show when={roles().length === 0}>
          <Badge variant="dashed">no role here</Badge>
        </Show>
        <For each={roles()}>{(r) => <Badge>{r}</Badge>}</For>
        <Show when={guest()}>
          <Badge variant="accent">Guest</Badge>
        </Show>
      </Show>
    </span>
  )
}
