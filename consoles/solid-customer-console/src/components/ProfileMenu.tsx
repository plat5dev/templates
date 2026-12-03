import { useQuery } from "@tanstack/solid-query"
import { Link } from "@tanstack/solid-router"
import { createSignal, Show } from "solid-js"
import { queries } from "../api/queries"
import { useAuth } from "../auth/AuthContext"
import { Icon } from "./icons"
import { initials } from "./initials"
import { RedeemDialog } from "./RedeemDialog"
import { Avatar } from "./ui/Badge"
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "./ui/Menu"

/**
 * You, at the sidebar's foot (`GET /user`), and a menu of what's yours: profile,
 * personal keys, redeeming an invite, signing out, and deleting your account.
 * Each item except Sign out shows only when its route check allows it.
 */
export function ProfileMenu(props: { allowed: Record<string, boolean> }) {
  const { logout } = useAuth()
  const [redeemOpen, setRedeemOpen] = createSignal(false)
  const userQuery = useQuery(() => queries.user())

  const name = () => (userQuery.isSuccess ? userQuery.data.name ?? "You" : "You")

  return (
    <>
      <Menu>
        <MenuTrigger class="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm text-text-2 transition-colors hover:bg-surface-2 hover:text-text data-open:bg-surface-2 data-open:text-text cursor-pointer">
          <Avatar text={initials(name())} />
          <span class="min-w-0 flex-1 truncate font-medium text-text">{name()}</span>
          <Icon name="chevronUp" class="text-muted" />
        </MenuTrigger>

        <MenuContent side="top" align="start" class="min-w-52">
          <Show when={props.allowed.profile}>
            <MenuItem
              render={(itemProps) => (
                <Link {...itemProps} to="/user">
                  <Icon name="profile" class="text-muted" />
                  Profile
                </Link>
              )}
            />
          </Show>
          <Show when={props.allowed.keys}>
            <MenuItem
              render={(itemProps) => (
                <Link {...itemProps} to="/user/keys">
                  <Icon name="keys" class="text-muted" />
                  Personal keys
                </Link>
              )}
            />
          </Show>
          <Show when={props.allowed.redeem}>
            <MenuItem onSelect={() => setRedeemOpen(true)}>
              <Icon name="invites" class="text-muted" />
              Redeem an invite
            </MenuItem>
          </Show>
          <Show when={props.allowed.profile || props.allowed.keys || props.allowed.redeem}>
            <MenuSeparator />
          </Show>
          <MenuItem onSelect={() => void logout()}>Sign out</MenuItem>
          <Show when={props.allowed.delete && props.allowed.profile}>
            <MenuItem
              danger
              render={(itemProps) => (
                <Link {...itemProps} to="/user" hash="delete-account">
                  Delete account
                </Link>
              )}
            />
          </Show>
        </MenuContent>
      </Menu>

      <RedeemDialog open={redeemOpen()} onOpenChange={setRedeemOpen} />
    </>
  )
}
