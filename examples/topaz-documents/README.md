# Topaz ReBAC Documents Example

A complete, standalone record-level authorization example combining Plat5 with [Topaz](https://www.topaz.sh/) (OpenID AuthZEN 1.0):

- **External ReBAC authorizer** (`plat5.yml`, `authorizer/`): Topaz Directory v3 evaluates both Plat5 hierarchy permissions (`organization_read`, `project_read`, …) and record-level document permissions (`docs_read`, `docs_write`, `docs_delete`).
- **Documents API** (`api/`): Go + Fiber service that manages documents and sharing relationships, wraps node creation/membership routes to seed Topaz tuples, and cleans up relations on `node.purged` lifecycle events.

## Run

Copy this example into a new project:

```bash
plat5 init my-docs-app --example topaz-documents
cd my-docs-app
plat5 start
```

Or run directly from this directory:

```bash
plat5 start
```
