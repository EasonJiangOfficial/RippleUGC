import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"
import { RippleLoader } from "@/components/shadcn/ripple-loader"

/**
 * RIPPLE x LINEAR redesign (docs/design/RIPPLE-LINEAR-SPEC.md §6).
 *
 * ONE filled blue variant (`default`). Everything else is neutral: `outline`
 * is the ghost (transparent plate + hairline), `ghost` is the text button.
 * "If a screen appears to need two blue buttons, one of them is not primary."
 *
 * Two things every variant here had to fix, not just restyle:
 *  - `hover:bg-primary/90` and friends compiled to ZERO CSS. Tailwind 3.4
 *    cannot put an opacity modifier on a `var(--x)`-backed theme colour, so
 *    every hover state in this kit was silently dead. Hovers are now solid
 *    tokens (`--color-primary-hover`, `--surface-hover`) or color-mix().
 *  - `shadow`/`shadow-sm` on a button is decorative elevation, which this
 *    language does not use (spec §5). Presence comes from the fill or the
 *    hairline.
 */
const buttonVariants = cva(
  [
    "relative inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md",
    "text-[13px] font-medium tracking-[-0.006em]",
    "transition-colors duration-state ease-state",
    // Focus is the blue, on every variant. Accessibility floor, not a style.
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
    "disabled:pointer-events-none disabled:opacity-50",
    // A loading button IS disabled (it must not fire twice) but it should
    // not LOOK disabled — the loader is the signal. Two attribute selectors
    // beat `:disabled` on specificity, so this wins deterministically
    // rather than by class order.
    "[&[aria-busy=true]:disabled]:opacity-100",
    "[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
    // Mobile touch target (spec §4): pad the HIT AREA, not the visual box.
    // 36px + 2x6px = 48; the 32px compact size lands exactly on 44. Vertical
    // only (`inset-x-0`) so buttons sitting side by side in a toolbar cannot
    // steal each other's taps.
    "after:content-[''] max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-1.5",
  ].join(" "),
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground hover:bg-[var(--color-primary-hover)]",
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-[color-mix(in_srgb,var(--color-danger)_86%,black)]",
        outline:
          "border border-[var(--border-strong)] bg-transparent text-foreground hover:bg-[var(--surface-hover)]",
        secondary:
          "border border-[var(--glass-border)] bg-[var(--surface-secondary)] text-foreground hover:bg-[var(--surface-hover)]",
        ghost: "text-foreground hover:bg-[var(--surface-hover)]",
        link: "text-[var(--link)] underline-offset-4 hover:underline",
      },
      size: {
        // Spec §4 compact padding: 10px 16px (h-9) and 8px 12px (h-8).
        default: "h-9 px-4 py-2",
        sm: "h-8 rounded-md px-3 text-[12px]",
        lg: "h-10 rounded-md px-5",
        icon: "h-9 w-9 px-0",
        // Density variants (redesign plan §1). `default` (h-9 = 36px) is the
        // standard control height; `compact` (h-8 = 32px) for dense toolbars/
        // table actions; `touch` (h-11 = 44px) for mobile touch targets.
        compact: "h-8 rounded-md px-3",
        touch: "h-11 rounded-md px-5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
  /**
   * Shows the RippleLoader in the leading slot and blocks the click.
   * The rotating-arc spinner idiom is banned repo-wide (see
   * app/__tests__/boot-path-ripple-loader.test.tsx); this is the one
   * loading motif.
   * Ignored under `asChild` — Slot demands exactly one child.
   */
  loading?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    { className, variant, size, asChild = false, loading = false, disabled, children, ...props },
    ref
  ) => {
    const Comp = asChild ? Slot : "button"
    const showLoader = loading && !asChild
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        disabled={showLoader ? true : disabled}
        aria-busy={showLoader || undefined}
        {...props}
      >
        {/* One expression, not two: under `asChild` Slot demands exactly ONE
            child, and `{null}{children}` counts as two. */}
        {showLoader ? (
          <>
            <RippleLoader
              variant="inline"
              size={14}
              color="current"
              hideLabel
              className="shrink-0"
            />
            {children}
          </>
        ) : (
          children
        )}
      </Comp>
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
