import type { JSX } from "@solidjs/web"
import { For, Show } from "solid-js"
import type { AuditEvent } from "../api/types"
import { Badge, type BadgeVariant } from "./ui/Badge"
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "./ui/Collapsible"

/** One audit event: actor, route or action, outcome, metadata, and collapsible change details. */
export function AuditEventRow(props: { event: AuditEvent; actor: string; where?: JSX.Element }) {
  const entries = () => (props.event.details ? Object.entries(props.event.details) : [])
  const label = () => {
    if (props.event.action) return props.event.action
    return [props.event.method, props.event.route].filter(Boolean).join(" ") || props.event.service
  }

  return (
    <div class="space-y-1.5 px-4 py-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <strong class="text-sm font-medium text-text">{props.actor}</strong>
          <code class="rounded bg-surface-2 px-1.5 py-0.5 text-xs text-text break-all">
            {label()}
          </code>
          <Show when={props.event.source === "service"}>
            <Badge variant="muted">service</Badge>
          </Show>
        </div>
        <Badge variant={outcomeVariant(props.event)}>{outcomeText(props.event)}</Badge>
      </div>

      <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <span>{new Date(props.event.occurred_at).toLocaleString()}</span>
        <span>·</span>
        <span class="font-mono">{props.event.service}</span>
        <span>·</span>
        <span>{authLabel(props.event)}</span>
        <Show when={props.where}>
          <span>·</span>
          <span>{props.where}</span>
        </Show>
      </div>

      <Show when={entries().length > 0}>
        <Collapsible class="pt-1">
          <CollapsibleTrigger>
            {(state) => (
              <>
                <span class="font-mono text-[0.6875rem]">{state.open ? "▾" : "▸"}</span>
                <span>
                  {entries().length} {entries().length === 1 ? "change" : "changes"}
                </span>
              </>
            )}
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <ul class="mt-2 space-y-1 rounded-md border border-rule bg-bg px-3 py-2 text-xs text-text-2">
              <For each={entries()}>
                {([field, change]) => (
                  <li class="flex flex-wrap items-baseline gap-1.5">
                    <code class="text-text">{field}</code>
                    <span class="break-all">{describeChange(change)}</span>
                  </li>
                )}
              </For>
            </ul>
          </CollapsiblePanel>
        </Collapsible>
      </Show>
    </div>
  )
}

function authLabel(e: AuditEvent): string {
  switch (e.actor.auth_type) {
    case "jwt":
      return "sign-in"
    case "user_key":
      return "user key"
    case "member_key":
      return "member key"
    case "service_account_key":
      return "service account key"
    default:
      return e.actor.type
  }
}

function outcomeText(e: AuditEvent): string {
  switch (e.outcome) {
    case "responded":
      return e.status ? String(e.status) : "done"
    case "rejected":
      return e.status ? `refused ${e.status}` : "refused"
    case "no_response":
      return "no response"
    case "recorded":
      return "recorded"
    default:
      return "pending"
  }
}

function outcomeVariant(e: AuditEvent): BadgeVariant {
  if (e.outcome === "recorded") return "default"
  if (e.outcome === "responded" && e.status != null && e.status < 400) return "default"
  if (e.outcome === "pending" || e.outcome === "no_response") return "dashed"
  return "danger"
}

function describeChange(change: unknown): string {
  if (change && typeof change === "object" && "to" in change) {
    const c = change as { from?: unknown; to?: unknown }
    return `${show(c.from)} → ${show(c.to)}`
  }
  return show(change)
}

function show(v: unknown): string {
  if (v === null || v === undefined) return "—"
  return typeof v === "string" ? v : JSON.stringify(v)
}
