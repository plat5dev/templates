// The example API's tasks (`../api`), as routed by the operator gateway under `/services/api`:
// `GET /services/api/projects/{project_id}/tasks`. The operator gateway discovers the
// `api` service and its routes from Plat5's control plane. When adapting this console to
// another API (such as `examples/topaz-documents`) or your own service, change this file
// and src/appTabs.tsx.

/** The kind whose nodes have tasks. */
export const tasksKind = "project"

export type TaskStatus = "todo" | "in_progress" | "done"

/** `created_by` is the member id of whoever created it. */
export type Task = {
  id: string
  project_id: string
  title: string
  status: TaskStatus
  created_by: string
  created_at: string
  updated_at: string
}
