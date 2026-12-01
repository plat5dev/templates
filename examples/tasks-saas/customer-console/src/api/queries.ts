import { infiniteQueryOptions, queryOptions } from "@tanstack/solid-query"
import { api } from "./endpoints"

/**
 * Shared TanStack Query keys and option factories. Every mutation invalidates from
 * these keys so views (sidebar, profile menu, lists) stay in sync without globals.
 */
export const queryKeys = {
  user: () => ["user"] as const,
  profile: () => ["user", "profile"] as const,
  myKeys: () => ["user", "keys"] as const,
  myAudit: () => ["user", "audit-events"] as const,
  myNodes: (kind?: string, deleted = false) => ["user", "nodes", { kind: kind ?? "all", deleted }] as const,
  allMyNodes: () => ["user", "nodes"] as const,

  node: (path: string) => ["node", path] as const,
  membership: (path: string) => ["membership", path] as const,
  children: (path: string, collection: string, deleted = false) =>
    ["children", path, collection, { deleted }] as const,
  allChildren: (path: string, collection: string) => ["children", path, collection] as const,

  roles: (path: string) => ["roles", path] as const,
  bindings: (path: string) => ["bindings", path] as const,
  members: (rootPath: string) => ["members", rootPath] as const,
  member: (rootPath: string, memberId: string) => ["member", rootPath, memberId] as const,
  membershipKeys: (rootPath: string) => ["membership-keys", rootPath] as const,
  memberKeys: (rootPath: string, memberId: string) => ["member-keys", rootPath, memberId] as const,
  serviceAccounts: (path: string) => ["service-accounts", path] as const,
  serviceAccountKeys: (path: string, id: string) => ["service-account-keys", path, id] as const,
  invites: (path: string) => ["invites", path] as const,
  auditEvents: (path: string) => ["audit-events", path] as const,
  tasks: (projectPath: string) => ["tasks", projectPath] as const,
}

export const queries = {
  user: () =>
    queryOptions({
      queryKey: queryKeys.user(),
      queryFn: () => api.getUser(),
    }),

  profile: () =>
    queryOptions({
      queryKey: queryKeys.profile(),
      queryFn: () => api.getProfile(),
    }),

  myKeys: () =>
    queryOptions({
      queryKey: queryKeys.myKeys(),
      queryFn: () => api.listMyKeys(),
    }),

  myAudit: () =>
    infiniteQueryOptions({
      queryKey: queryKeys.myAudit(),
      queryFn: ({ pageParam }) => api.listMyAuditEvents(pageParam),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last) =>
        last.has_more && last.audit_events.length > 0
          ? last.audit_events[last.audit_events.length - 1]!.id
          : undefined,
      retry: false,
    }),

  myNodes: (kind?: string, deleted = false) =>
    queryOptions({
      queryKey: queryKeys.myNodes(kind, deleted),
      queryFn: () => api.listMyNodes(kind, deleted),
    }),

  node: (path: string) =>
    queryOptions({
      queryKey: queryKeys.node(path),
      queryFn: () => api.getNode(path),
    }),

  membership: (path: string) =>
    queryOptions({
      queryKey: queryKeys.membership(path),
      queryFn: () => api.getMembership(path),
    }),

  children: (path: string, collection: string, deleted = false) =>
    queryOptions({
      queryKey: queryKeys.children(path, collection, deleted),
      queryFn: () => api.listChildren(path, collection, deleted),
    }),

  roles: (path: string) =>
    queryOptions({
      queryKey: queryKeys.roles(path),
      queryFn: () => api.listRoles(path),
    }),

  bindings: (path: string) =>
    queryOptions({
      queryKey: queryKeys.bindings(path),
      queryFn: () => api.listBindings(path),
    }),

  members: (rootPath: string) =>
    queryOptions({
      queryKey: queryKeys.members(rootPath),
      queryFn: () => api.listMembers(rootPath),
    }),

  membershipKeys: (rootPath: string) =>
    queryOptions({
      queryKey: queryKeys.membershipKeys(rootPath),
      queryFn: () => api.listMembershipKeys(rootPath),
    }),

  memberKeys: (rootPath: string, memberId: string) =>
    queryOptions({
      queryKey: queryKeys.memberKeys(rootPath, memberId),
      queryFn: () => api.listMemberKeys(rootPath, memberId),
    }),

  serviceAccounts: (path: string) =>
    queryOptions({
      queryKey: queryKeys.serviceAccounts(path),
      queryFn: () => api.listServiceAccounts(path),
    }),

  serviceAccountKeys: (path: string, id: string) =>
    queryOptions({
      queryKey: queryKeys.serviceAccountKeys(path, id),
      queryFn: () => api.listServiceAccountKeys(path, id),
    }),

  invites: (path: string) =>
    queryOptions({
      queryKey: queryKeys.invites(path),
      queryFn: () => api.listInvites(path),
    }),

  auditEvents: (path: string) =>
    infiniteQueryOptions({
      queryKey: queryKeys.auditEvents(path),
      queryFn: ({ pageParam }) => api.listAuditEvents(path, pageParam),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last) =>
        last.has_more && last.audit_events.length > 0
          ? last.audit_events[last.audit_events.length - 1]!.id
          : undefined,
    }),

  tasks: (projectPath: string) =>
    queryOptions({
      queryKey: queryKeys.tasks(projectPath),
      queryFn: () => api.listTasks(projectPath),
    }),
}
