/**
 * BoostedMark — the visual mark for a BOOSTED campaign (owner, 2026-08-14,
 * verbatim: "in the planning and posting flow and even the planner rows,
 * the boosted ones should look differnet like it should have stars or
 * soemthing").
 *
 * "Stars or something" is the INTENT, not a literal spec, and a filled gold
 * star would fight the design language. `docs/design/ripple-v2-visual-spec.md`
 * is explicit: status is TYPOGRAPHIC — "a 7px square dot + micro mono label
 * in the status color. Never a filled pill." — radius is 0, and depth is
 * structural, not atmospheric. This component IS that recipe, not a
 * reinvention of it: `components/posts/PostPlannerTable.tsx` already uses
 * the identical micro-mono-caps-label pattern for the per-row brand tag, so
 * a boosted mark built the same way reads as one system rather than a second
 * visual language bolted on. The Klein accent (`--color-primary`) is reused
 * rather than a new "boosted" hue because the spec already uses Klein for
 * "this is special / selected" (the `inset 2px 0 0` accent edge on
 * hover/selection) — boosted campaigns being special is exactly that same
 * meaning, not a distinct status.
 *
 * ⛳ THREE REDUNDANT CHANNELS, so no single one has to carry it (2026-08-15):
 *   1. A SHAPE — the rocket glyph, which survives greyscale, a colour-blind
 *      read, and a 2am glance across 147 planner rows. It replaced an
 *      anonymous 7px square that said "a status exists" and nothing more; the
 *      same rocket already means "boosted" on the fulfilment choice
 *      (`components/campaigns/wizard/FulfilmentChoice.tsx`), so this is the
 *      product's existing glyph for the concept, not a new one.
 *   2. The WORD "Boosted", at `font-semibold` — legible to a screen reader and
 *      in a monochrome print-out.
 *   3. The Klein border + label colour, which is the *last* channel rather
 *      than the only one.
 *
 * Read `CAMPAIGN_FULFILMENT.BOOSTED` from `lib/plan/boosted-campaigns.ts`
 * (never re-derive "boosted") and pass it straight through as the `boosted`
 * prop.
 */
"use client";

import { Rocket } from "lucide-react";

import { cn } from "@/lib/utils";
import { BOOSTED_BENEFIT_HEADLINE } from "@/lib/plan/boosted-campaigns";

export function BoostedMark({ className }: { readonly className?: string }) {
  return (
    <span
      data-testid="boosted-mark"
      title={BOOSTED_BENEFIT_HEADLINE}
      className={cn(
        "inline-flex items-center gap-1 rounded-sm border border-[var(--color-primary)] px-1.5 py-0.5 text-micro font-mono font-semibold uppercase text-[var(--color-primary)]",
        className,
      )}
    >
      <Rocket aria-hidden="true" className="h-3 w-3 shrink-0" />
      Boosted
    </span>
  );
}
