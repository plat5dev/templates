import { useQuery } from "@tanstack/solid-query"
import { createMemo, type Accessor } from "solid-js"
import { api } from "../api/endpoints"
import type { Member } from "../api/types"

/**
 * Looks up members by id in a tree (`GET /orgs/{organization}/members/{member_id}`),
 * removed ones included, for names beside a task's author or an audit event's actor.
 */
export function useMembers(
  rootPath: Accessor<string>,
  ids: Accessor<(string | null)[]>,
): Accessor<Map<string, Member>> {
  const uniqueIds = createMemo(() => [...new Set(ids().filter((id): id is string => Boolean(id)))].sort())

  const query = useQuery(() => ({
    queryKey: ["member-lookup", rootPath(), uniqueIds()],
    queryFn: async () => {
      const list = await Promise.all(uniqueIds().map((id) => api.getMember(rootPath(), id).catch(() => null)))
      return new Map(list.filter((m): m is Member => m !== null).map((m) => [m.id, m]))
    },
    enabled: uniqueIds().length > 0,
    initialData: new Map<string, Member>(),
  }))

  return () => query.data
}
