import { For, Show } from "solid-js"
import { ApiError } from "../api/client"
import { CopyButton } from "./ui/Badge"
import { buttonClass } from "./ui/Button"

/**
 * Surfaces an error's `message`, `details.fields` validation errors, `403` required
 * permissions, `401` re-authentication prompt, and `request_id` for support/debugging.
 */
export function ErrorAlert(props: { error: unknown; onDismiss?: () => void }) {
  const apiErr = () => (props.error instanceof ApiError ? props.error : null)
  const message = () => (props.error instanceof Error ? props.error.message : String(props.error))
  const required = () => {
    const err = apiErr()
    return err && err.status === 403 ? err.requiredPermissions : []
  }
  const fields = () => apiErr()?.fieldErrors ?? []
  const requestId = () => apiErr()?.requestId ?? null
  const isExpired = () => apiErr()?.status === 401

  return (
    <Show when={props.error}>
      <div
        role="alert"
        class={[
          "relative grid min-w-0 gap-1.5 rounded-lg border border-danger border-l-[3px] bg-danger-wash px-4 py-3 text-sm text-text",
          props.onDismiss ? "pr-10" : "",
        ]}
      >
        <div class="font-medium text-danger break-words">{message()}</div>

        <Show when={fields().length > 0}>
          <ul class="list-disc space-y-0.5 pl-5 text-xs text-text-2">
            <For each={fields()}>
              {(f) => (
                <li class="break-words">
                  <Show when={f.path}>
                    <code class="mr-1.5 rounded bg-surface-2 px-1 py-0.5 font-mono text-text">{f.path}</code>
                  </Show>
                  <span>{f.message}</span>
                </li>
              )}
            </For>
          </ul>
        </Show>

        <Show when={required().length > 0}>
          <div class="font-mono text-xs text-text-2 break-words">
            To do this, ask an admin for {required().length > 1 ? "one of " : ""}
            <For each={required()}>
              {(perm, i) => (
                <>
                  {i() > 0 && ", "}
                  <code class="rounded bg-surface-2 px-1 py-0.5 text-text">{perm}</code>
                </>
              )}
            </For>
            .
          </div>
        </Show>

        <Show when={isExpired()}>
          <div class="pt-0.5">
            <a class={buttonClass("primary", "sm")} href="/login?expired=1">
              Sign in again
            </a>
          </div>
        </Show>

        <Show when={requestId()}>
          {(rid) => (
            <div class="flex flex-wrap items-center gap-1 font-mono text-xs text-text-2">
              <span class="text-muted">request_id=</span>
              <span class="select-all break-all">{rid()}</span>
              <CopyButton value={rid()} label="Request ID" />
            </div>
          )}
        </Show>

        <Show when={props.onDismiss}>
          <button
            type="button"
            aria-label="Close"
            onClick={() => props.onDismiss?.()}
            class="absolute top-2 right-2 inline-grid h-6 w-6 place-items-center rounded text-base leading-none text-muted hover:bg-surface-2 hover:text-text cursor-pointer"
          >
            ×
          </button>
        </Show>
      </div>
    </Show>
  )
}
