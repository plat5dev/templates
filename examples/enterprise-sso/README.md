# Enterprise SSO Example

A complete, standalone enterprise multi-tenant example showing advanced `plat5.yml` features alongside plane-separated Keycloak SSO and AuthZEN operator authorization:

- **3-level hierarchy** (`plat5.yml`): `organization → project → environment`.
- **Enterprise access & limits** (`plat5.yml`): root-scoped `custom_roles`, SSO `policy_claims` (`amr`, `idp_connection`), and tiered `rate_limits` (`free`, `pro`, `enterprise`).
- **Plane-separated Keycloak IdP** (`idp/`): local Keycloak 26.1 importing two isolated realms (`plat5-customer` and `plat5-operator`), with self-registration disabled (`registrationAllowed: false`), ROPC disabled (`directAccessGrantsEnabled: false`), PKCE (`S256`) enforced on browser clients, and `amr` + `idp_connection` (plus `roles` on the operator realm) protocol mappers wired into tokens.
- **Operator AuthZEN authorizer** (`operator.yml`, `authorizer/`): Cerbos PDP enforcing role-based operator policies (`operator` / `support-admin` full access, `support-readonly` read-only `GET`/`HEAD`, deny by default).
- **Domain service** (`service/`): Go 1.25 + Fiber service with Plat5 error envelope, audit headers, and opt-in `X-Plat5-Signature v2` verification.
- **CI & Deploy** (`.github/workflows/`, `plat5.staging.yml`, `plat5.prod.yml`): GitHub Actions config validation and staging/production config overlays.

## Quick start

Copy this example into a new project and initialize `.env.local`:

```bash
plat5 init my-enterprise-app --example enterprise-sso
cd my-enterprise-app
cp .env.example .env.local
plat5 start
```

Or run directly from this directory:

```bash
cp .env.example .env.local
plat5 start
```

## Local Keycloak & seeded accounts

- **Keycloak Admin Console:** `http://localhost:8080` (`admin` / `admin`)
- **Customer realm (`plat5-customer`):**
  - Browser OIDC client (Auth Code + PKCE): `plat5`
  - Seeded customer user: `dev@example.com` / `password` (`amr: ["pwd", "mfa"]`, `idp_connection: "keycloak-customer-sso"`)
  - CLI `client_credentials` client: `plat5-cli` / `plat5-customer-cli-secret`
- **Operator realm (`plat5-operator`):**
  - Browser OIDC client (Auth Code + PKCE): `operator-console`
  - Seeded operators:
    - `operator@example.com` / `password` (role: `operator`)
    - `support@example.com` / `password` (role: `support-readonly`)
  - CLI `client_credentials` client: `operator-cli` / `plat5-operator-cli-secret`
- **Operator Authorizer (Cerbos):** `http://localhost:3592` (`OPERATOR_AUTHORIZER_URL=http://cerbos:3592`)

## Walkthrough (`curl`)

ROPC (`grant_type=password`) is intentionally disabled. Use OAuth 2.0 `client_credentials` from the CLI clients to exercise both planes after `plat5 start`:

```bash
# 1. Mint a customer JWT (realm: plat5-customer, emits aud=plat5, amr, idp_connection)
CUST_TOKEN=$(curl -sf -X POST http://localhost:8080/realms/plat5-customer/protocol/openid-connect/token \
  -d 'grant_type=client_credentials' \
  -d 'client_id=plat5-cli' \
  -d 'client_secret=plat5-customer-cli-secret' | jq -r '.access_token')

# 2. Create an organization and call the domain service on the customer gateway (:5400)
curl -sf -X POST http://localhost:5400/orgs \
  -H "Authorization: Bearer $CUST_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"display_name":"Acme Enterprise","slug":"acme"}' | jq

curl -sf http://localhost:5400/orgs/acme/service \
  -H "Authorization: Bearer $CUST_TOKEN" | jq

curl -sf -X POST http://localhost:5400/orgs/acme/service/items \
  -H "Authorization: Bearer $CUST_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"Launch checklist"}' | jq

# 3. Mint an operator JWT (realm: plat5-operator, emits aud=operator-console, roles=["operator"])
OP_TOKEN=$(curl -sf -X POST http://localhost:8080/realms/plat5-operator/protocol/openid-connect/token \
  -d 'grant_type=client_credentials' \
  -d 'client_id=operator-cli' \
  -d 'client_secret=plat5-operator-cli-secret' | jq -r '.access_token')

# 4. Query identity via the operator gateway (:5410) — authorized by Cerbos AuthZEN
curl -sf http://localhost:5410/services/identity/nodes \
  -H "Authorization: Bearer $OP_TOKEN" \
  -H "X-Plat5-Operator-Reason: INC-1001" | jq

# 5. Plane isolation check: customer token MUST be rejected by the operator gateway (401)
curl -i -s http://localhost:5410/services/identity/nodes \
  -H "Authorization: Bearer $CUST_TOKEN" | head -n 5
```

## Running service tests

```bash
cd service && go test -race -count=1 ./...
```
