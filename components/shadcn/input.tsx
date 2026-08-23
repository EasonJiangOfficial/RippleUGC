import * as React from "react"

import { cn } from "@/lib/utils"
import { RippleLoader } from "@/components/shadcn/ripple-loader"

/**
 * RIPPLE x LINEAR redesign (spec §4/§5). An input is defined by its EDGE, not
 * by a fill, and it carries no shadow. Focus turns the border blue and adds a
 * 1px accent ring, mirroring `.glass-input:focus` in app/globals.css.
 *
 * The error state reads `aria-invalid`, which shadcn's own <FormControl>
 * already sets from react-hook-form — so a field inside a <Form> turns red
 * with no extra prop at any call site.
 */
export const inputBaseClass = [
  "flex h-9 w-full rounded-md border border-input bg-[var(--input-bg)] px-3 py-2",
  "text-[13px] tracking-[-0.006em] text-[var(--input-text)]",
  "transition-[border-color,box-shadow] duration-state ease-state",
  "file:border-0 file:bg-transparent file:text-[13px] file:font-medium file:text-foreground",
  "placeholder:text-[var(--input-placeholder)]",
  "focus-visible:outline-none focus-visible:border-[var(--input-focus-border)] focus-visible:ring-1 focus-visible:ring-ring",
  "aria-[invalid=true]:border-[var(--color-danger)] aria-[invalid=true]:focus-visible:ring-[var(--color-danger)]",
  "disabled:cursor-not-allowed disabled:bg-[var(--surface-secondary)] disabled:text-[var(--text-faint)] disabled:opacity-60",
].join(" ")

export interface InputProps extends React.ComponentProps<"input"> {
  /** Shows the RippleLoader inside the field's trailing edge. */
  loading?: boolean
}

const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, loading = false, ...props }, ref) => {
    const field = (
      <input
        type={type}
        className={cn(inputBaseClass, loading && "pr-9", className)}
        ref={ref}
        {...props}
      />
    )
    if (!loading) return field
    return (
      <span className="relative block w-full">
        {field}
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2">
          <RippleLoader variant="inline" size={14} hideLabel />
        </span>
      </span>
    )
  }
)
Input.displayName = "Input"

export { Input }
