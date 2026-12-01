import { createSignal, Show } from "solid-js"
import { ApiError } from "../api/client"
import { api } from "../api/endpoints"
import { ErrorAlert } from "../components/ErrorAlert"
import { Button } from "../components/ui/Button"
import { Field, FieldDescription, FieldLabel, Input } from "../components/ui/Field"

/** Ask for any org by slug. Only someone who may read it gets a 200; others get the same 403. */
export function OrgProbe() {
  const [org, setOrg] = createSignal("")
  const [probing, setProbing] = createSignal(false)
  const [result, setResult] = createSignal<string | null>(null)
  const [error, setError] = createSignal<unknown>(null)

  async function onProbe(e: SubmitEvent) {
    e.preventDefault()
    const slug = org().trim()
    if (!slug) return
    setProbing(true)
    setResult(null)
    setError(null)
    const path = `/orgs/${slug}`
    try {
      const node = await api.getNode(path)
      setResult([`GET ${path}`, "HTTP 200", JSON.stringify(node, null, 2)].join("\n"))
    } catch (err) {
      if (err instanceof ApiError) {
        setResult(
          [
            `GET ${path}`,
            `HTTP ${err.status} ${err.code}`,
            err.message,
            err.body ? JSON.stringify(err.body, null, 2) : null,
          ]
            .filter((line) => line !== null)
            .join("\n"),
        )
      } else {
        setError(err)
      }
    } finally {
      setProbing(false)
    }
  }

  return (
    <div class="space-y-3">
      <ErrorAlert error={error()} onDismiss={() => setError(null)} />
      <form onSubmit={(e) => void onProbe(e)} class="space-y-3 rounded-lg border border-rule bg-bg p-4">
        <Field name="probe_org">
          <FieldLabel>Organization slug</FieldLabel>
          <Input mono value={org()} onValueChange={setOrg} placeholder="acme" required />
          <FieldDescription>
            Try one of yours, one you&apos;re not in, and one that doesn&apos;t exist.
          </FieldDescription>
        </Field>
        <div>
          <Button type="submit" disabled={probing() || !org().trim()}>
            {probing() ? "Asking…" : "Get org"}
          </Button>
        </div>
      </form>
      <Show when={result()}>
        {(output) => (
          <pre class="max-h-64 overflow-auto rounded-lg bg-code-bg p-3.5 text-xs leading-relaxed text-code-text">
            {output()}
          </pre>
        )}
      </Show>
    </div>
  )
}
