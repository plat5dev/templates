import type { JSX } from "@solidjs/web"
import { Card, CardBody, CardHead, PageHead } from "../components/ui/Badge"
import { config } from "../config"
import { useRouteChecks } from "../org/routeChecks"
import { KeyProbe } from "./KeyProbe"
import { OrgProbe } from "./OrgProbe"

// Self-contained teaching page and interactive probes.
// To drop it when forking: delete `src/learn/`, its route in `src/router.tsx`,
// and its link in `src/components/Layout.tsx`.

function Section(props: { title: string; children: JSX.Element }) {
  return (
    <Card>
      <CardHead>
        <h2 class="text-sm font-semibold text-text">{props.title}</h2>
      </CardHead>
      <CardBody class="space-y-3 text-sm leading-relaxed text-text-2 [&_code]:rounded [&_code]:bg-surface-2 [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-xs [&_code]:text-text [&_strong]:font-semibold [&_strong]:text-text">
        {props.children}
      </CardBody>
    </Card>
  )
}

export function LearnPage() {
  // No links or buttons of its own, but its batch carries the profile menu's checks.
  useRouteChecks(() => ({}))

  return (
    <div class="max-w-3xl space-y-5">
      <PageHead
        eyebrow="/learn"
        title="How it works"
        lede="This starter signs people in, navigates organizations and projects, and calls your API—while Plat5's gateway handles auth, membership, and permissions."
      />

      <Section title="One credential">
        <p>
          Signing in (OAuth with PKCE) returns a token, sent as <code>Authorization: Bearer</code> on every call.
          The same token reaches every organization you belong to; there are no org-scoped sessions. Personal API
          keys (<code>/user/keys</code>) and service account keys go in the same header.
        </p>
      </Section>

      <Section title="The path names the node">
        <p>
          Paths carry slugs: <code>/orgs/acme/projects/web/tasks</code>. The gateway resolves slugs, enforces your
          roles there, and forwards to your API at <code>/projects/{"{project_id}"}/tasks</code> with{" "}
          <code>X-Plat5-Member-Id</code>. Your API never touches tokens or slugs.
        </p>
        <p>
          User routes live at <code>GET /user</code>, <code>/user/keys</code>, and your API&apos;s{" "}
          <code>/user/profile</code> (forwarded as <code>/users/{"{user_id}"}/profile</code>).
        </p>
      </Section>

      <Section title="What you can do here">
        <p>
          <code>GET …/membership</code> returns your member ID, roles, and resolved permissions for display. To hide
          controls you can&apos;t use, each page batches its links and button requests into one{" "}
          <code>POST /access/routes</code> call. The gateway still enforces every real request; a refusal is{" "}
          <code>403</code> with <code>permissions</code> and never reveals whether a resource exists.
        </p>
      </Section>

      <Section title="Who has access">
        <p>
          A <strong>binding</strong> gives a member a role on one node. <strong>Access</strong> shows direct and
          inherited bindings. <strong>Members</strong> lists everyone in the organization, including{" "}
          <strong>guests</strong> (people with roles only on projects) and <strong>service accounts</strong>.
        </p>
        <p>
          <strong>Invites</strong> are links to <code>/login?invite=</code>. The token stays in the browser during
          PKCE sign-in, then <code>POST /user/invites/redeem</code> joins you and opens the target node.
        </p>
      </Section>

      <Section title="Try it: an API key">
        <p>
          Calls the gateway with only the key you paste as <code>Authorization: Bearer</code>.
        </p>
        <KeyProbe />
      </Section>

      <Section title="Try it: another organization">
        <p>
          Calls <code>GET /orgs/{"{organization}"}</code> with your sign-in token. Not a member and nonexistent
          organizations answer with the exact same <code>403</code>.
        </p>
        <OrgProbe />
      </Section>

      <Section title="Local stack">
        <ul class="list-disc space-y-1.5 pl-5">
          <li>
            Gateway: <code>{config.gatewayUrl}</code>
          </li>
          <li>
            Auth issuer: <code>{config.authIssuer}</code> (redirect <code>{config.authRedirectUri}</code>)
          </li>
          <li>
            Your API behind the gateway with <code>plat5.yml</code> applied (<code>plat5 start</code> wires both)
          </li>
        </ul>
      </Section>
    </div>
  )
}
