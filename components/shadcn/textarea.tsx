import * as React from "react"

import { cn } from "@/lib/utils"
import { inputBaseClass } from "@/components/shadcn/input"

/**
 * RIPPLE x LINEAR redesign. Shares the input recipe (edge, no fill, no
 * shadow, blue focus, aria-invalid error) and only overrides the box.
 */
const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentProps<"textarea">
>(({ className, ...props }, ref) => {
  return (
    <textarea
      className={cn(inputBaseClass, "h-auto min-h-[72px] leading-relaxed", className)}
      ref={ref}
      {...props}
    />
  )
})
Textarea.displayName = "Textarea"

export { Textarea }
