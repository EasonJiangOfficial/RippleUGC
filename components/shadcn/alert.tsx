import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

/**
 * RIPPLE x LINEAR redesign (spec §2). Four variants, because a UI has to be
 * able to report state: neutral, plus the semantic trio. Each coloured
 * variant is its own token as a 12% plate with a 28% hairline and the token
 * itself as the text colour — the exact pairing
 * `__tests__/design/palette-contrast.test.ts` holds to WCAG AA.
 *
 * `border-destructive/50` compiled to ZERO CSS in Tailwind 3.4, so the old
 * destructive alert had no border at all; color-mix() replaces it.
 */
const alertVariants = cva(
  "relative w-full rounded-xl border px-4 py-3 text-[13px] [&>svg+div]:translate-y-[-2px] [&>svg]:absolute [&>svg]:left-4 [&>svg]:top-3.5 [&>svg]:size-4 [&>svg~*]:pl-7",
  {
    variants: {
      variant: {
        default:
          "border-[var(--glass-border)] bg-[var(--surface-secondary)] text-[var(--text-body)] [&>svg]:text-[var(--text-muted)]",
        destructive:
          "border-[color-mix(in_srgb,var(--color-danger)_28%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)] [&>svg]:text-[var(--color-danger)]",
        success:
          "border-[color-mix(in_srgb,var(--color-success)_28%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)] [&>svg]:text-[var(--color-success)]",
        warning:
          "border-[color-mix(in_srgb,var(--color-warning)_28%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)] [&>svg]:text-[var(--color-warning)]",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

const Alert = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & VariantProps<typeof alertVariants>
>(({ className, variant, ...props }, ref) => (
  <div
    ref={ref}
    role="alert"
    className={cn(alertVariants({ variant }), className)}
    {...props}
  />
))
Alert.displayName = "Alert"

const AlertTitle = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLHeadingElement>
>(({ className, ...props }, ref) => (
  <h5
    ref={ref}
    className={cn(
      "mb-0.5 text-[13px] font-medium leading-none tracking-[-0.006em]",
      className
    )}
    {...props}
  />
))
AlertTitle.displayName = "AlertTitle"

const AlertDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn("text-[13px] leading-relaxed [&_p]:leading-relaxed", className)}
    {...props}
  />
))
AlertDescription.displayName = "AlertDescription"

export { Alert, AlertTitle, AlertDescription, alertVariants }
