"use client";

/**
 * CostMark — THE PRICE OF THE THING YOU ARE ABOUT TO DO, WHERE YOU DO IT.
 *
 * Owner, 2026-08-14: *"also make sure it's pretty obvious editing costs 4
 * credits while posting costs .50 per platform"*. Not on a pricing page: at the
 * control that spends the money.
 *
 * ═══ THE DESIGN PROBLEM, WHICH IS A BALANCE AND NOT A VOLUME KNOB ══════════
 * A cost annotation has to be UNMISSABLE at the moment of spending and must
 * still not shout over the primary action beside it. `docs/design/
 * ripple-v2-visual-spec.md` already answers exactly this for STATUS, and a
 * price is the same kind of thing — supporting information that must be found
 * in one glance — so this borrows that recipe rather than inventing a competing
 * one:
 *
 *   "**Status**: typographic — 7px square dot + micro mono label in the status
 *    color. Never a filled pill."
 *
 * So: no fill, no pill, no badge, no radius, no colour block. The mark earns
 * its attention from TYPE HIERARCHY, which the spec sets out as
 * `heading > content > control > label`, and this uses three of those four
 * levels at once so the eye lands on the total first:
 *
 *   ▪ COST                                        1.5 credits   ← micro-caps
 *     0.5 credits per platform, 3 platforms selected              label + the
 *     4 credits left after this                                   mono figure
 *
 *   line 1  a 7px square + `micro` (11px mono caps, +8%) label, and the TOTAL
 *           as `mono-data` at 13px/500 with `tabular-nums`. The figure is the
 *           only thing on the mark set above 12px — that, not colour and not a
 *           box, is what makes it findable.
 *   line 2  the UNIT breakdown at `control` (12px, sentence case). This is the
 *           line that does the owner's actual job: it names the unit and the
 *           multiplier, so the total is checkable rather than magic.
 *   line 3  the consequence — what is left afterwards, or the shortfall.
 *
 * Depth is STRUCTURAL: one `hairline` rule above and 8px of air, the spec's
 * "flat is the default … no blurs, no offset plates". At 390px the top row
 * wraps (label above figure) and nothing is clipped; nothing here has a fixed
 * width.
 *
 * ═══ COLOUR IS NEVER THE MESSAGE ═══════════════════════════════════════════
 * The tone shifts the dot and the figure between the ink/chalk default and
 * `--color-warning`, and BOTH themes get that for free because every value is a
 * theme token (`text-themed*`, `--hairline`, `--color-warning`) rather than a
 * hex. But the meaning is carried by the LABEL TEXT — "COST" vs "SHORT" — so a
 * creator who cannot distinguish the two hues reads the same sentence. Removing
 * the colour entirely would lose nothing but emphasis.
 *
 * ═══ IT HOLDS NO PRICE OF ITS OWN ══════════════════════════════════════════
 * Presentational, prop-driven, zero fetches. Every string arrives already
 * composed by `lib/plan/cost-copy.ts` from `priceCredits(...)`, so there is no
 * number in this file to go stale and nothing here to update when a rate table
 * version is appended.
 */
import { cn } from "@/lib/utils";

/** `cost` = the ordinary quote. `short` = the balance will not cover it. */
export type CostMarkTone = "cost" | "short";

export interface CostMarkProps {
  /**
   * The micro-caps label. Says WHAT the figure is, and in the `short` tone it
   * is what carries the warning without relying on the hue — keep it a word,
   * not a sentence.
   */
  readonly label: string;
  /** The composed total, e.g. `1.5 credits`. Already pluralised by cost-copy. */
  readonly amount: string;
  /** The unit breakdown, e.g. `0.5 credits per platform, 3 platforms selected`. */
  readonly unitNote: string;
  /** What is left afterwards, or the shortfall. Omitted when not known. */
  readonly detail?: string | null;
  readonly tone?: CostMarkTone;
  readonly testId?: string;
  /** Extra layout classes from the host surface. Never colour. */
  readonly className?: string;
}

export function CostMark({
  label,
  amount,
  unitNote,
  detail,
  tone = "cost",
  testId = "cost-mark",
  className,
}: CostMarkProps) {
  const short = tone === "short";
  // `--color-warning` rather than danger: a shortfall is a "not yet", not a
  // failure, and the spec reserves crimson for failed/destructive.
  const toneText = short ? "text-[var(--color-warning)]" : "text-themed";
  const labelText = short ? "text-[var(--color-warning)]" : "text-themed-muted";

  return (
    <div
      data-testid={testId}
      data-tone={tone}
      className={cn("border-t border-[var(--hairline)] pt-2", className)}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5">
          {/* The spec's status mark, exactly: a 7px SQUARE, current colour,
              radius 0. `aria-hidden` because the label beside it already says
              everything the square does. */}
          <span
            aria-hidden
            className={cn("h-[7px] w-[7px] shrink-0 bg-current", labelText)}
          />
          <span className={cn("font-mono text-micro uppercase", labelText)}>
            {label}
          </span>
        </span>
        <span
          data-testid={`${testId}-amount`}
          className={cn(
            "font-mono text-[13px] font-medium leading-none nums",
            toneText,
          )}
        >
          {amount}
        </span>
      </div>

      {/* THE LINE THAT NAMES THE UNIT. Sentence case at `control` size, one
          step below the body copy it supports — a caps sentence at this length
          would read as a heading and compete with the control above it
          (__tests__/design/typography-hierarchy.test.ts). */}
      <p
        data-testid={`${testId}-unit`}
        className="mt-1 text-control text-themed-muted"
      >
        {unitNote}
      </p>

      {detail && (
        <p
          data-testid={`${testId}-detail`}
          className={cn("mt-0.5 text-control", short ? toneText : "text-themed-dim")}
        >
          {detail}
        </p>
      )}
    </div>
  );
}
