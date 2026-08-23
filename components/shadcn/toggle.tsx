"use client"

import * as React from "react"
import * as TogglePrimitive from "@radix-ui/react-toggle"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

/**
 * RIPPLE x LINEAR redesign. `on` is a neutral filled state (the interactive
 * tint plus the primary text colour), NOT the accent — a toolbar of blue
 * toggles would break the one-flashlight rule (spec §6).
 */
const toggleVariants = cva(
  [
    "relative inline-flex items-center justify-center gap-1.5 rounded-md text-[13px] font-medium tracking-[-0.006em]",
    "transition-colors duration-state ease-state",
    "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-foreground",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
    "disabled:pointer-events-none disabled:opacity-50",
    "data-[state=on]:bg-[color-mix(in_srgb,var(--foreground)_8%,transparent)] data-[state=on]:text-foreground",
    "[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
    "after:content-[''] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-1.5",
  ].join(" "),
  {
    variants: {
      variant: {
        default: "bg-transparent",
        outline:
          "border border-[var(--border-strong)] bg-transparent hover:bg-[var(--surface-hover)]",
      },
      size: {
        default: "h-8 px-2 min-w-8",
        sm: "h-7 px-1.5 min-w-7",
        lg: "h-9 px-2.5 min-w-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

const Toggle = React.forwardRef<
  React.ElementRef<typeof TogglePrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof TogglePrimitive.Root> &
    VariantProps<typeof toggleVariants>
>(({ className, variant, size, ...props }, ref) => (
  <TogglePrimitive.Root
    ref={ref}
    className={cn(toggleVariants({ variant, size, className }))}
    {...props}
  />
))

Toggle.displayName = TogglePrimitive.Root.displayName

export { Toggle, toggleVariants }
