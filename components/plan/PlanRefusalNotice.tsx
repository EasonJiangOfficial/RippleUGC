"use client";

/**
 * PlanRefusalNotice — the ONE rendering of "the server said no, and here is the
 * way out", used by every surface where a plan/trial refusal can reach a
 * creator (the composer, the composer's assets step, the planner, the
 * auto-edit send form).
 *
 * THE DEAD END IT REPLACES: these refusals used to land as a 4-second
 * `toast.error(body.error)` or as a line of grey text with no control beside
 * it. `lib/plan/refusal-action.ts` decides WHETHER there is a next action and
 * WHERE it goes; this component is only the render, so a second surface can
 * never disagree with a first about what "upgrade required" means.
 *
 * DESIGN — `docs/design/ripple-v2-visual-spec.md`, matching `BoostedMark`
 * rather than inventing a competing register:
 *   · status is TYPOGRAPHIC — a 7px SQUARE dot plus a micro mono caps label.
 *     Never a filled pill; radius stays 0 (the spec's 2px allowance is for
 *     elements under 24px tall, which this panel is not).
 *   · depth is STRUCTURAL — a 1px `border`-weight edge, flat fill. No shadow,
 *     no blur, no gradient.
 *   · the ACTION is sentence case at `text-control`, because "a control is
 *     never set in caps" and it sits one step below the body copy it acts on.
 *   · NEVER COLOUR ALONE — the warn hue is carried by the dot AND by the word
 *     next to it, so the panel reads identically in greyscale, to a screen
 *     reader, and to a colour-blind creator.
 *   · both themes come free: every value is a theme token (`--color-warning`
 *     is `#8A5A00` in Day / `#E2C14B` in Night), and the layout wraps at 390px
 *     because the action row is its own flex line rather than a right-hand
 *     column.
 */

import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import type { PlanRefusalAction } from "@/lib/plan/refusal-action";

export interface PlanRefusalNoticeProps {
  /** Micro-caps eyebrow. Kept short — it is a label, not a sentence. */
  readonly label?: string;
  /** The headline, in the creator's words. Usually the server's `error`. */
  readonly title: string;
  /** Optional second line of explanation. */
  readonly detail?: string;
  /**
   * The way out, from `planRefusalAction(body)`. `null` renders the panel with
   * NO button — deliberately, because a refusal that names no route must not
   * grow a fake exit.
   */
  readonly action: PlanRefusalAction | null;
  /** Extra content on the action row (e.g. the assets step's credit top-up). */
  readonly children?: React.ReactNode;
  readonly className?: string;
  readonly testId?: string;
}

export function PlanRefusalNotice({
  label = "Plan required",
  title,
  detail,
  action,
  children,
  className,
  testId = "plan-refusal-notice",
}: PlanRefusalNoticeProps) {
  return (
    <div
      data-testid={testId}
      role="status"
      className={cn(
        "border border-themed bg-black/[0.03] px-4 py-3 dark:bg-white/[0.04]",
        className,
      )}
    >
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--color-warning)]">
        <span
          aria-hidden="true"
          className="h-[7px] w-[7px] shrink-0 bg-[var(--color-warning)]"
        />
        {label}
      </span>
      <p className="mt-2 text-sm font-medium text-themed">{title}</p>
      {detail ? (
        <p className="mt-1 text-xs text-themed-muted">{detail}</p>
      ) : null}
      {action || children ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {action ? (
            <Link href={action.href} data-testid={`${testId}-action`}>
              <Button type="button" size="sm" variant="primary">
                {action.label}
              </Button>
            </Link>
          ) : null}
          {children}
        </div>
      ) : null}
    </div>
  );
}
