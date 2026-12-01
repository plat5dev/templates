# Enterprise SSO Example

A complete, standalone enterprise multi-tenant example showing advanced `plat5.yml` features alongside Keycloak SSO:

- **3-level hierarchy** (`plat5.yml`): `organization → project → environment`.
- **Enterprise access & limits** (`plat5.yml`): root-scoped `custom_roles`, SSO `policy_claims` (`amr`, `idp_connection`), and tiered `rate_limits` (`free`, `pro`, `enterprise`).
- **External IdP** (`idp/`): local Keycloak container with preconfigured realm for both the customer and operator planes.
- **Domain service** (`service/`): bare Go + Fiber service ready for your domain routes.
- **CI & Deploy** (`.github/workflows/`, `plat5.staging.yml`, `plat5.prod.yml`): GitHub Actions config validation and staging/production config overlays.

## Run

Copy this example into a new project:

```bash
plat5 init my-enterprise-app --example enterprise-sso
cd my-enterprise-app
plat5 start
```

Or run directly from this directory:

```bash
plat5 start
```
