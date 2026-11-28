import type { JSX } from "@solidjs/web"
import { Link } from "@tanstack/solid-router"
import { Show } from "solid-js"
import { Button } from "./Button"
import { toast } from "./overlays"

export type BadgeVariant = "default" | "accent" | "danger" | "dashed" | "muted"

const badgeClasses: Record<BadgeVariant, string> = {
  default: "border-rule-strong text-text-2",
  accent: "border-accent text-accent-text bg-accent-wash",
  danger: "border-danger text-danger bg-danger-wash",
  dashed: "border-rule-strong border-dashed text-muted",
  muted: "border-rule bg-surface-2 text-muted",
}

export function Badge(props: { variant?: BadgeVariant; class?: string; children: JSX.Element }) {
  return (
    <span
      class={[
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[0.6875rem] font-medium leading-tight whitespace-nowrap align-middle",
        badgeClasses[props.variant ?? "default"],
        props.class,
      ]}
    >
      {props.children}
    </span>
  )
}

/** State is shape, not color: filled is active, hollow is paused/pending, struck is over. */
export function Status(props: { value: string }) {
  const hollow = () => props.value === "suspended" || props.value === "pending"
  const struck = () =>
    props.value === "removed" ||
    props.value === "revoked" ||
    props.value === "expired" ||
    props.value === "deleted"
  const doubleRing = () => props.value === "redeemed"

  return (
    <span
      class={[
        "inline-flex items-center gap-1.5 text-xs whitespace-nowrap",
        hollow() ? "text-muted" : struck() ? "text-muted line-through" : "text-text-2",
      ]}
    >
      <span
        aria-hidden="true"
        class={[
          "inline-block rounded-full",
          doubleRing()
            ? "h-1.5 w-1.5 ring-1 ring-text ring-offset-2 ring-offset-surface bg-transparent border border-text"
            : hollow()
              ? "h-1.75 w-1.75 border-[1.5px] border-muted bg-transparent"
              : struck()
                ? "h-1.75 w-1.75 bg-rule-strong"
                : "h-1.75 w-1.75 bg-text",
        ]}
      />
      {props.value}
    </span>
  )
}

export function Avatar(props: {
  text: string
  square?: boolean
  size?: "sm" | "md"
  class?: string
}) {
  return (
    <span
      aria-hidden="true"
      class={[
        "grid shrink-0 place-items-center border border-rule bg-surface-2 font-semibold uppercase text-text-2 select-none",
        props.square ? "rounded-md font-mono text-[0.625rem]" : "rounded-full text-[0.6875rem]",
        props.size === "sm" ? "h-6 w-6" : "h-7 w-7",
        props.class,
      ]}
    >
      {props.text}
    </span>
  )
}

export function Card(props: { danger?: boolean; class?: string; children: JSX.Element }) {
  return (
    <section
      class={[
        "min-w-0 rounded-xl border bg-surface",
        props.danger ? "border-danger/45" : "border-rule",
        props.class,
      ]}
    >
      {props.children}
    </section>
  )
}

export function CardHead(props: { children: JSX.Element; class?: string }) {
  return (
    <div class={["flex flex-wrap items-center justify-between gap-2 border-b border-rule px-5 py-3.5", props.class]}>
      {props.children}
    </div>
  )
}

export function CardBody(props: { children: JSX.Element; class?: string }) {
  return <div class={["space-y-4 p-5", props.class]}>{props.children}</div>
}

export function CardFoot(props: { children: JSX.Element; class?: string }) {
  return (
    <div class={["flex flex-wrap items-center gap-2 border-t border-rule px-5 py-3.5", props.class]}>
      {props.children}
    </div>
  )
}

export function PageHead(props: {
  eyebrow?: JSX.Element
  title: JSX.Element
  lede?: JSX.Element
  actions?: JSX.Element
}) {
  return (
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div class="min-w-0 space-y-1">
        <Show when={props.eyebrow}>
          <p class="font-mono text-xs text-muted break-all">{props.eyebrow}</p>
        </Show>
        <h1 class="text-2xl font-semibold tracking-tight text-text leading-tight">{props.title}</h1>
        <Show when={props.lede}>
          <p class="max-w-2xl text-sm text-text-2 pt-0.5">{props.lede}</p>
        </Show>
      </div>
      <Show when={props.actions}>
        <div class="flex flex-wrap items-center gap-2">{props.actions}</div>
      </Show>
    </header>
  )
}

export function LoadingState(props: { children?: JSX.Element; full?: boolean }) {
  return (
    <div
      class={
        props.full
          ? "flex min-h-[50vh] items-center justify-center px-4 text-sm text-muted"
          : "py-6 text-sm text-muted"
      }
    >
      {props.children ?? "Loading…"}
    </div>
  )
}

export function EmptyState(props: { title: string; description?: string; action?: JSX.Element }) {
  return (
    <div class="flex flex-col items-start gap-2 px-5 py-8 text-sm">
      <p class="font-medium text-text">{props.title}</p>
      <Show when={props.description}>
        <p class="max-w-md text-xs text-muted">{props.description}</p>
      </Show>
      <Show when={props.action}>
        <div class="pt-1">{props.action}</div>
      </Show>
    </div>
  )
}

/**
 * A link inside a sentence: links when its route check allows the target's main call,
 * plain text otherwise.
 */
export function TextLink(props: { allowed: boolean; to: string; children: JSX.Element }) {
  return (
    <Show when={props.allowed} fallback={<span>{props.children}</span>}>
      <Link
        to={props.to as never}
        class="font-medium text-accent-text hover:underline underline-offset-2"
      >
        {props.children}
      </Link>
    </Show>
  )
}

/** A list item's title: links to the item when its route check allows it, plain text otherwise. */
export function ListTitle(props: { allowed: boolean; to: string; children: JSX.Element }) {
  return (
    <Show when={props.allowed} fallback={<span class="font-medium text-text">{props.children}</span>}>
      <Link
        to={props.to as never}
        class="font-medium text-text hover:text-accent-text hover:underline underline-offset-2"
      >
        {props.children}
      </Link>
    </Show>
  )
}

/** One-time secret / token reveal box with copy actions and toast feedback. */
export function SecretBox(props: {
  title: string
  value: string
  hint?: JSX.Element
  secondaryLabel?: string
  secondaryValue?: string
  onDismiss?: () => void
}) {
  async function copy(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(`${label} copied`)
    } catch {
      toast.error("Couldn't copy to clipboard")
    }
  }

  return (
    <div class="space-y-2.5 rounded-xl border border-dashed border-accent bg-accent-wash p-4 text-sm">
      <div class="flex items-start justify-between gap-3">
        <strong class="font-semibold text-text">{props.title}</strong>
        <Show when={props.onDismiss}>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => props.onDismiss?.()}
            class="inline-grid h-6 w-6 shrink-0 place-items-center rounded text-muted hover:bg-surface-2 hover:text-text cursor-pointer"
          >
            ×
          </button>
        </Show>
      </div>
      <code class="block rounded-md bg-code-bg px-3 py-2 text-xs text-code-text select-all break-all">
        {props.value}
      </code>
      <div class="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" onClick={() => void copy("Secret", props.value)}>
          Copy
        </Button>
        <Show when={props.secondaryLabel && props.secondaryValue}>
          <Button
            size="sm"
            onClick={() => void copy(props.secondaryLabel!, props.secondaryValue!)}
          >
            Copy {props.secondaryLabel!.toLowerCase()}
          </Button>
        </Show>
      </div>
      <Show when={props.hint}>
        <div class="text-xs text-text-2">{props.hint}</div>
      </Show>
    </div>
  )
}

/** Small inline button to copy an ID or slug. */
export function CopyButton(props: { value: string; label?: string }) {
  async function onCopy() {
    try {
      await navigator.clipboard.writeText(props.value)
      toast.success(`${props.label ?? "Value"} copied`)
    } catch {
      toast.error("Couldn't copy to clipboard")
    }
  }

  return (
    <button
      type="button"
      onClick={() => void onCopy()}
      class="inline-flex items-center rounded px-1.5 py-0.5 text-xs text-muted transition-colors hover:bg-surface-2 hover:text-text cursor-pointer"
      title={`Copy ${props.label ?? "value"}`}
    >
      Copy
    </button>
  )
}
