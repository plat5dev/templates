import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { api } from "../api/endpoints"
import { queries, queryKeys } from "../api/queries"
import type { Task, TaskStatus } from "../api/types"
import { ErrorAlert } from "../components/ErrorAlert"
import { memberName } from "../components/names"
import { NodeHead } from "../components/NodeHead"
import { EmptyState, LoadingState } from "../components/ui/Badge"
import { Button } from "../components/ui/Button"
import { Input } from "../components/ui/Field"
import { confirm, toast } from "../components/ui/overlays"
import { SegmentedControl, SegmentedControlItem } from "../components/ui/SegmentedControl"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/Select"
import { useNodeView, useRootView } from "../org/nodeView"
import { useRouteChecks } from "../org/routeChecks"
import { useMembers } from "../org/useMembers"

const STATUS_OPTIONS: { value: TaskStatus; label: string }[] = [
  { value: "todo", label: "To do" },
  { value: "in_progress", label: "In progress" },
  { value: "done", label: "Done" },
]

type Filter = "all" | TaskStatus

/** A project's tasks, on your API: `/orgs/{organization}/projects/{project}/tasks`. */
export function TasksPage() {
  const project = useNodeView()
  const org = useRootView()
  const queryClient = useQueryClient()

  const [filter, setFilter] = createSignal<Filter>("all")
  const [title, setTitle] = createSignal("")
  const [editingId, setEditingId] = createSignal<string | null>(null)
  const [editTitle, setEditTitle] = createSignal("")
  const [error, setError] = createSignal<unknown>(null)

  const tasksQuery = useQuery(() => queries.tasks(project().path))
  const tasks = createMemo(() => (tasksQuery.isSuccess ? tasksQuery.data : []))

  const authors = useMembers(
    () => org().path,
    () => tasks().map((t) => t.created_by),
  )

  const first = () => tasks()[0]
  const can = useRouteChecks(
    () => ({
      create: { method: "POST", path: `${project().path}/tasks` },
      update: first() ? { method: "PATCH", path: `${project().path}/tasks/${first()!.id}` } : null,
      remove: first() ? { method: "DELETE", path: `${project().path}/tasks/${first()!.id}` } : null,
    }),
    () => !tasksQuery.isPending,
  )

  const createMutation = useMutation(() => ({
    mutationFn: (nextTitle: string) => api.createTask(project().path, nextTitle),
    onSuccess: async () => {
      setTitle("")
      setError(null)
      await queryClient.invalidateQueries({ queryKey: queryKeys.tasks(project().path) })
    },
    onError: (err) => setError(err),
  }))

  const updateMutation = useMutation(() => ({
    mutationFn: (vars: { id: string; body: { title?: string; status?: TaskStatus } }) =>
      api.updateTask(project().path, vars.id, vars.body),
    onSuccess: async () => {
      setEditingId(null)
      setError(null)
      await queryClient.invalidateQueries({ queryKey: queryKeys.tasks(project().path) })
    },
    onError: (err) => setError(err),
  }))

  const deleteMutation = useMutation(() => ({
    mutationFn: (id: string) => api.deleteTask(project().path, id),
    onSuccess: async () => {
      setError(null)
      toast.success("Task deleted")
      await queryClient.invalidateQueries({ queryKey: queryKeys.tasks(project().path) })
    },
    onError: (err) => setError(err),
  }))

  function onCreate(e: SubmitEvent) {
    e.preventDefault()
    const trimmed = title().trim()
    if (!trimmed) return
    void createMutation.mutate(trimmed)
  }

  function startEdit(task: Task) {
    setEditingId(task.id)
    setEditTitle(task.title)
  }

  function saveEdit(task: Task) {
    const next = editTitle().trim()
    if (!next || next === task.title) {
      setEditingId(null)
      return
    }
    void updateMutation.mutate({ id: task.id, body: { title: next } })
  }

  async function onDelete(task: Task) {
    const yes = await confirm({
      title: "Delete this task?",
      description: `"${task.title}" will be permanently removed.`,
      confirmLabel: "Delete",
      danger: true,
    })
    if (!yes) return
    void deleteMutation.mutate(task.id)
  }

  function author(t: Task): string {
    if (t.created_by === project().membership.member_id) return "you"
    const m = authors().get(t.created_by)
    return m ? memberName(m) : t.created_by
  }

  const counts = createMemo(() => ({
    all: tasks().length,
    todo: tasks().filter((t) => t.status === "todo").length,
    in_progress: tasks().filter((t) => t.status === "in_progress").length,
    done: tasks().filter((t) => t.status === "done").length,
  }))

  const visible = createMemo(() => {
    const f = filter()
    return f === "all" ? tasks() : tasks().filter((t) => t.status === f)
  })

  return (
    <>
      <NodeHead
        title={project().name}
        section="tasks"
        lede="Tasks in this project, served by your API."
      />

      <ErrorAlert error={error()} onDismiss={() => setError(null)} />
      <Show when={tasksQuery.isError}>
        <ErrorAlert error={tasksQuery.error} />
      </Show>

      <div class="space-y-4">
        {/* Quick-add + status filter bar */}
        <div class="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            aria-label="Filter tasks by status"
            value={filter()}
            onValueChange={(next) => next && setFilter(next as Filter)}
          >
            <SegmentedControlItem value="all">
              All <span class="font-mono text-[0.6875rem] text-muted">{counts().all}</span>
            </SegmentedControlItem>
            <SegmentedControlItem value="todo">
              To do <span class="font-mono text-[0.6875rem] text-muted">{counts().todo}</span>
            </SegmentedControlItem>
            <SegmentedControlItem value="in_progress">
              In progress <span class="font-mono text-[0.6875rem] text-muted">{counts().in_progress}</span>
            </SegmentedControlItem>
            <SegmentedControlItem value="done">
              Done <span class="font-mono text-[0.6875rem] text-muted">{counts().done}</span>
            </SegmentedControlItem>
          </SegmentedControl>
        </div>

        <Show when={can.create}>
          <form onSubmit={onCreate} class="flex flex-wrap items-center gap-2 rounded-xl border border-rule bg-surface p-3">
            <Input
              aria-label="New task"
              value={title()}
              onValueChange={setTitle}
              required
              maxlength={255}
              placeholder="Add a task…"
              class="flex-1 basis-56"
            />
            <Button type="submit" variant="primary" disabled={createMutation.isPending || !title().trim()}>
              {createMutation.isPending ? "Adding…" : "Add task"}
            </Button>
          </form>
        </Show>

        <Switch>
          <Match when={tasksQuery.isPending}>
            <LoadingState />
          </Match>
          <Match when={visible().length === 0}>
            <div class="rounded-xl border border-rule bg-surface">
              <EmptyState
                title={filter() === "all" ? "No tasks yet" : "No tasks in this status"}
                description={
                  filter() === "all"
                    ? "Use the field above to create the first task in this project."
                    : "Switch the filter to see tasks in other statuses."
                }
              />
            </div>
          </Match>
          <Match when={visible().length > 0}>
            <div class="divide-y divide-rule rounded-xl border border-rule bg-surface">
              <For each={visible()}>
                {(task) => (
                  <div class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div class="min-w-0 flex-1">
                      <Show
                        when={editingId() === task.id}
                        fallback={
                          <div>
                            <button
                              type="button"
                              disabled={!can.update}
                              title={can.update ? "Click to rename" : undefined}
                              onClick={() => startEdit(task)}
                              class={[
                                "text-left text-sm font-medium transition-colors",
                                can.update ? "cursor-text hover:text-accent-text" : "cursor-default",
                                task.status === "done" ? "text-muted line-through" : "text-text",
                              ]}
                            >
                              {task.title}
                            </button>
                            <div class="text-xs text-muted">by {author(task)}</div>
                          </div>
                        }
                      >
                        <div class="flex flex-wrap items-center gap-2">
                          <Input
                            size="sm"
                            aria-label="Task title"
                            value={editTitle()}
                            onValueChange={setEditTitle}
                            maxlength={255}
                            autofocus
                            class="max-w-md flex-1"
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault()
                                saveEdit(task)
                              }
                              if (e.key === "Escape") setEditingId(null)
                            }}
                          />
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={updateMutation.isPending || !editTitle().trim()}
                            onClick={() => saveEdit(task)}
                          >
                            Save
                          </Button>
                          <Button size="sm" onClick={() => setEditingId(null)}>
                            Cancel
                          </Button>
                        </div>
                      </Show>
                    </div>

                    <div class="flex items-center gap-2">
                      <Select
                        items={STATUS_OPTIONS}
                        value={task.status}
                        disabled={!can.update}
                        onValueChange={(next) => {
                          if (next && next !== task.status) {
                            void updateMutation.mutate({ id: task.id, body: { status: next as TaskStatus } })
                          }
                        }}
                      >
                        <SelectTrigger size="sm" aria-label={`Status of ${task.title}`} class="w-32">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <For each={STATUS_OPTIONS}>
                            {(opt) => <SelectItem value={opt.value}>{opt.label}</SelectItem>}
                          </For>
                        </SelectContent>
                      </Select>

                      <Show when={can.remove}>
                        <Button size="sm" variant="ghost" onClick={() => void onDelete(task)}>
                          Delete
                        </Button>
                      </Show>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </Match>
        </Switch>
      </div>
    </>
  )
}
