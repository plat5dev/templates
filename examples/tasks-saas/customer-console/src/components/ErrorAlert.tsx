import { For, Show } from "solid-js"
import { ApiError } from "../api/client"

/**
 * An error's `message`, as the API wrote it. A 403 never says whether something
 * exists; its `details.permissions` say what to ask an admin for.
 */
export function ErrorAlert(props: { error: unknown; onDismiss?: () => void }) {
  const message = () => (props.error instanceof Error ? props.error.message : String(props.error))
  const required = () =>
    props.error instanceof ApiError && props.error.status === 403 ? props.error.requiredPermissions : []

  return (
    <Show when={props.error}>
      <div
        role="alert"
        class={[
          "relative grid min-w-0 gap-1.5 rounded-lg border border-danger border-l-[3px] bg-danger-wash px-4 py-3 text-sm text-text",
          props.onDismiss ? "pr-10" : "",
        ]}
      >
        <div class="font-medium text-danger">{message()}</div>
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
