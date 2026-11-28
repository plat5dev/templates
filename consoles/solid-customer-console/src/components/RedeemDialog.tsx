import { useMutation, useQueryClient } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import { createSignal } from "solid-js"
import { api } from "../api/endpoints"
import { queryKeys } from "../api/queries"
import { nodeHome } from "../api/tree"
import { INVITE_QUERY } from "../auth/session"
import { ErrorAlert } from "./ErrorAlert"
import { Button } from "./ui/Button"
import {
  Dialog,
  DialogBackdrop,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/Dialog"
import { Field, FieldDescription, FieldLabel, Input } from "./ui/Field"
import { toast } from "./ui/overlays"

/** The token in an invite link (`…/login?invite=<token>`), or the text itself: a bare token. */
function inviteToken(text: string): string {
  const t = text.trim()
  return URL.canParse(t) ? (new URL(t).searchParams.get(INVITE_QUERY) ?? t) : t
}

/**
 * Redeem an invite while signed in: paste its link or its token. `POST
 * /user/invites/redeem` joins you, and opens the node the answer names.
 */
export function RedeemDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [text, setText] = createSignal("")
  const [error, setError] = createSignal<unknown>(null)

  const redeemMutation = useMutation(() => ({
    mutationFn: (token: string) => api.redeemInvite(token),
    onSuccess: async ({ node }) => {
      setText("")
      setError(null)
      await queryClient.invalidateQueries({ queryKey: queryKeys.allMyNodes() })
      props.onOpenChange(false)
      toast.success(`Joined ${node.display_name}`)
      void navigate({ to: nodeHome(node) as never })
    },
    onError: (err) => setError(err),
  }))

  function onSubmit(e: SubmitEvent) {
    e.preventDefault()
    if (!text().trim()) return
    setError(null)
    void redeemMutation.mutate(inviteToken(text()))
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => {
        if (!next) setError(null)
        props.onOpenChange(next)
      }}
    >
      <DialogBackdrop />
      <DialogContent>
        <form onSubmit={onSubmit}>
          <DialogHeader>
            <DialogTitle>Redeem an invite</DialogTitle>
            <DialogDescription>
              Join an organization or project with a link someone shared with you.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <ErrorAlert error={error()} onDismiss={() => setError(null)} />
            <Field name="invite_link">
              <FieldLabel>Invite link or token</FieldLabel>
              <Input
                mono
                value={text()}
                onValueChange={setText}
                required
                placeholder="https://…/login?invite=…"
                autofocus
              />
              <FieldDescription>Paste the full link or the bare token.</FieldDescription>
            </Field>
          </DialogBody>
          <DialogFooter>
            <DialogClose>Cancel</DialogClose>
            <Button type="submit" variant="primary" disabled={redeemMutation.isPending || !text().trim()}>
              {redeemMutation.isPending ? "Redeeming…" : "Redeem"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
