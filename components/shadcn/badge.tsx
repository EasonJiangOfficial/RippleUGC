import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

/**
 * RIPPLE x LINEAR redesign (spec §2/§4/§6).
 *
 * Badges are GREYSCALE by default — a badge is a label, and blue is reserved
 * for the one action per view. The `accent` variant exists for the rare
 * "selected/current" chip, and the three semantic variants exist because a UI
 * must be able to report state. Each semantic plate is its own token at 14%
 * with a 30% hairline, which is the pairing
 * `__tests__/design/palette-contrast.test.ts` holds to WCAG AA.
 *
 * Geometry: radius 4 (`rounded-sm` -> --radius-badge), padding 0 6px, 12px
 * text, 20px tall. `hover:bg-primary/80` was dead CSS (Tailwind 3.4 cannot
 * put an opacity modifier on a var-backed colour) and a badge is not
 * interactive anyway, so the hovers are gone rather than fixed.
 */
const badgeVariants = cva(
  "inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-sm border px-1.5 text-[12px] font-medium leading-none [&_svg]:size-3 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "border-[var(--glass-border)] bg-[var(--surface-hover)] text-[var(--text-body)]",
        secondary:
          "border-transparent bg-[color-mix(in_srgb,var(--foreground)_10%,transparent)] text-[var(--text-body)]",
        outline: "border-[var(--border-strong)] bg-transparent text-foreground",
        accent:
          "border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] text-[var(--link)]",
        success:
          "border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_14%,transparent)] text-[var(--color-success)]",
        warning:
          "border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_14%,transparent)] text-[var(--color-warning)]",
        destructive:
          "border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] text-[var(--color-danger)]",
        // Pill geometry for count chips and filter tokens.
        pill: "rounded-full border-[var(--glass-border)] bg-[var(--surface-hover)] px-2 text-[var(--text-body)]",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  )
}

export { Badge, badgeVariants }
