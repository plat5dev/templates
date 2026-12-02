import { Show } from "solid-js"
import type { Key } from "../api/types"
import { Badge, Status } from "./ui/Badge"
import { Button } from "./ui/Button"

/** One API key row: name, prefix, dates, and Revoke while active. */
export function KeyRow(props: { k: Key; onRevoke?: () => void }) {
  const permCount = () => props.k.allowed_permissions?.length ?? 0
  return (
    <div class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div class="min-w-0 flex-1 space-y-0.5">
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-medium text-text">{props.k.name || "Unnamed key"}</span>
          <Show when={permCount() > 0}>
            <Badge variant="muted" class="font-mono">
              {permCount()} permission{permCount() === 1 ? "" : "s"}
            </Badge>
          </Show>
          <Show when={props.k.revoked_at}>
            <Status value="revoked" />
          </Show>
        </div>
        <div class="font-mono text-xs text-muted break-all">
          {props.k.key_prefix}… · {props.k.id}
        </div>
        <div class="text-xs text-muted">
          Created {new Date(props.k.created_at).toLocaleString()}
          <Show when={props.k.revoked_at}>
            {(revokedAt) => <> · Revoked {new Date(revokedAt()).toLocaleString()}</>}
          </Show>
        </div>
      </div>
      <Show when={!props.k.revoked_at && props.onRevoke}>
        <Button size="sm" variant="danger" onClick={() => props.onRevoke?.()}>
          Revoke
        </Button>
      </Show>
    </div>
  )
}
