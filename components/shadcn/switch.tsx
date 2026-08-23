"use client"

import * as React from "react"
import * as SwitchPrimitives from "@radix-ui/react-switch"

import { cn } from "@/lib/utils"

/**
 * RIPPLE x LINEAR redesign. 36x20 track, accent when on, `--border-strong`
 * when off (a real grey in both themes, unlike the old `bg-input` which is
 * the input EDGE colour and reads as nothing on a light card).
 *
 * The knob is `--color-primary-foreground`, not a hardcoded white: it is the
 * "readable on the accent" token, so when a brand theme swaps the accent for
 * a light colour the knob flips to dark ink with it.
 */
const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitives.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitives.Root>
>(({ className, ...props }, ref) => (
  <SwitchPrimitives.Root
    className={cn(
      "peer relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent",
      "transition-colors duration-state ease-state",
      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
      "disabled:cursor-not-allowed disabled:opacity-50",
      // The OFF track is mixed from --text-faint rather than --border-strong:
      // strong-hairline over white is #dfe0e2, and a white knob on that is a
      // 1.2:1 smudge. Read by eye in the light 1440 capture.
      "data-[state=checked]:bg-primary data-[state=unchecked]:bg-[color-mix(in_srgb,var(--text-faint)_60%,var(--surface-hover))]",
      "after:content-[''] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-3",
      className
    )}
    {...props}
    ref={ref}
  >
    <SwitchPrimitives.Thumb
      className={cn(
        "pointer-events-none block h-4 w-4 rounded-full bg-[var(--color-primary-foreground)] ring-0 transition-transform duration-state ease-state data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0"
      )}
    />
  </SwitchPrimitives.Root>
))
Switch.displayName = SwitchPrimitives.Root.displayName

export { Switch }
