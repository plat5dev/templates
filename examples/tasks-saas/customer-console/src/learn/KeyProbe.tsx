import { createSignal, For, Show } from "solid-js"
import { ApiError } from "../api/client"
import { api } from "../api/endpoints"
import { chainFromPath } from "../api/tree"
import { ErrorAlert } from "../components/ErrorAlert"
import { Button } from "../components/ui/Button"
import { Field, FieldLabel, Input } from "../components/ui/Field"
import { lastScope } from "../org/lastScope"

async function runProbe(path: string, key: string): Promise<string> {
  try {
    const data = await api.probe<unknown>(path, key)
    return `HTTP 200\n${JSON.stringify(data, null, 2)}`
  } catch (err) {
    if (err instanceof ApiError) {
      return [
        `HTTP ${err.status} ${err.code}`,
        err.message,
        err.requestId ? `request_id=${err.requestId}` : null,
        err.body ? JSON.stringify(err.body, null, 2) : null,
      ]
        .filter(Boolean)
        .join("\n")
    }
    throw err
  }
}

/** Paste any key and call a path with it, or compare a user route against an org route. */
export function KeyProbe() {
  const org = chainFromPath(lastScope() ?? "")[0]?.path ?? "/orgs/dev"
  const [key, setKey] = createSignal("")
  const [path, setPath] = createSignal("/user")
  const [running, setRunning] = createSignal(false)
  const [result, setResult] = createSignal<string | null>(null)
  const [error, setError] = createSignal<unknown>(null)

  const shortcuts: [string, string][] = [
    ["user", "/user"],
    ["orgs", "/user/nodes?kind=organization"],
    ["keys", "/user/keys"],
    ["org", org],
    ["membership", `${org}/membership`],
    ["member keys", `${org}/membership/keys`],
    ["projects", `${org}/projects`],
  ]

  async function run(fn: () => Promise<string>) {
    setRunning(true)
    setResult(null)
    setError(null)
    try {
      setResult(await fn())
    } catch (err) {
      setError(err)
    } finally {
      setRunning(false)
    }
  }

  function onTry(e: SubmitEvent) {
    e.preventDefault()
    if (key().trim()) void run(() => runProbe(path().trim(), key().trim()))
  }

  function onBoth() {
    const k = key().trim()
    if (!k) return
    void run(async () => {
      const parts = [
        "A personal key (plat5-uk-1-…) passes on both: it acts as you across your orgs. An org-scoped member key (plat5-mk-1-…) or service account key (plat5-sa-1-…) is 403 on the user route and works only in its own org. A 401 means the key is unknown or revoked.",
        "",
      ]
      for (const p of ["/user", `${org}/membership`]) {
        parts.push(`### GET ${p}`, await runProbe(p, k), "")
      }
      return parts.join("\n")
    })
  }

  return (
    <div class="space-y-3">
      <ErrorAlert error={error()} onDismiss={() => setError(null)} />
      <form onSubmit={onTry} class="space-y-3 rounded-lg border border-rule bg-bg p-4">
        <Field name="try_key">
          <FieldLabel>API key</FieldLabel>
          <Input
            mono
            value={key()}
            onValueChange={setKey}
            placeholder="plat5-uk-1-… or plat5-mk-1-…"
            required
          />
        </Field>
        <Field name="try_path">
          <FieldLabel>Path</FieldLabel>
          <Input mono value={path()} onValueChange={setPath} required />
          <div class="flex flex-wrap gap-1 pt-1">
            <For each={shortcuts}>
              {([label, target]) => (
                <Button size="sm" variant="ghost" onClick={() => setPath(target)}>
                  {label}
                </Button>
              )}
            </For>
          </div>
        </Field>
        <div class="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={running() || !key().trim()}>
            GET path
          </Button>
          <Button variant="primary" disabled={running() || !key().trim()} onClick={onBoth}>
            {running() ? "Running…" : "Try a user route and an org route"}
          </Button>
        </div>
      </form>
      <Show when={result()}>
        {(output) => (
          <pre class="max-h-96 overflow-auto rounded-lg bg-code-bg p-3.5 text-xs leading-relaxed text-code-text">
            {output()}
          </pre>
        )}
      </Show>
    </div>
  )
}
