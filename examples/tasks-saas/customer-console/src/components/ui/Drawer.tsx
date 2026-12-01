import {
  Drawer as SdkDrawer,
  DrawerBackdrop as SdkDrawerBackdrop,
  DrawerClose as SdkDrawerClose,
  DrawerContent as SdkDrawerContent,
  DrawerTitle as SdkDrawerTitle,
  DrawerTrigger as SdkDrawerTrigger,
} from "@ui-sdk/solid/drawer"
import type { ComponentProps } from "@solidjs/web"
import { omit } from "solid-js"
import { cx } from "./className"

export {
  SdkDrawer as Drawer,
  SdkDrawerClose as DrawerClose,
  SdkDrawerTitle as DrawerTitle,
  SdkDrawerTrigger as DrawerTrigger,
}

export function DrawerBackdrop(props: ComponentProps<typeof SdkDrawerBackdrop>) {
  const rest = omit(props, "class")
  return <SdkDrawerBackdrop {...rest} class={cx("fixed inset-0 z-40 bg-black/45", props.class) as never} />
}

export function DrawerContent(props: ComponentProps<typeof SdkDrawerContent>) {
  const rest = omit(props, "class")
  return (
    <SdkDrawerContent
      {...rest}
      class={
        cx(
          "z-50 flex h-dvh w-[min(17.5rem,85vw)] flex-col border-r border-rule bg-surface text-text shadow-pop",
          props.class,
        ) as never
      }
    />
  )
}
