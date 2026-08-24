"use client"

import * as React from "react"
import * as CheckboxPrimitive from "@radix-ui/react-checkbox"
import { Check, Minus } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * RIPPLE x LINEAR redesign. 16px box, radius 4, hairline edge until checked;
 * checked fills with the accent. The `shadow` is gone (spec §5).
 *
 * The `after:` block is the mobile touch target (spec §4): a transparent 44px
 * hit area around a 16px visual box, so the control stays compact without
 * being un-tappable. It only exists below the sm breakpoint.
 */
const Checkbox = React.forwardRef<
  React.ElementRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, ...props }, ref) => (
  <CheckboxPrimitive.Root
    ref={ref}
    className={cn(
      "peer relative grid h-4 w-4 shrink-0 place-content-center rounded-sm border border-[var(--border-strong)] bg-[var(--input-bg)]",
      "transition-colors duration-state ease-state",
      "hover:border-[var(--color-primary)]",
      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
      "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-[var(--border-strong)]",
      "aria-[invalid=true]:border-[var(--color-danger)]",
      "data-[state=checked]:border-[var(--color-primary)] data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground",
      "data-[state=indeterminate]:border-[var(--color-primary)] data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground",
      "after:content-[''] max-sm:after:absolute max-sm:after:-inset-3.5",
      className
    )}
    {...props}
  >
    <CheckboxPrimitive.Indicator
      className={cn("grid place-content-center text-current")}
    >
      {props.checked === "indeterminate" ? (
        <Minus className="h-3 w-3" strokeWidth={3} />
      ) : (
        <Check className="h-3 w-3" strokeWidth={3} />
      )}
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
))
Checkbox.displayName = CheckboxPrimitive.Root.displayName

export { Checkbox }
