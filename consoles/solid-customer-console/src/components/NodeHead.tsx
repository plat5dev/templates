import type { JSX } from "@solidjs/web"
import { useNodeView } from "../org/nodeView"
import { PageHead } from "./ui/Badge"
import { YourAccess } from "./YourAccess"

/** A page's head inside a node: the gateway path, your access here, and primary actions. */
export function NodeHead(props: {
  title: JSX.Element
  /** The path below the node: `members`, `bindings`, `tasks`, etc. */
  section?: string
  lede?: JSX.Element
  actions?: JSX.Element
}) {
  const view = useNodeView()

  return (
    <PageHead
      eyebrow={
        <>
          {view().path}
          {props.section ? `/${props.section}` : ""}
        </>
      }
      title={props.title}
      lede={
        <span class="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>
            {props.lede ?? (
              <>
                In <strong class="font-medium text-text">{view().name}</strong>.
              </>
            )}
          </span>
          <YourAccess membership={view().membership} />
        </span>
      }
      actions={props.actions}
    />
  )
}
