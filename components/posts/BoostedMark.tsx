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
 * the identical 7px-square-dot + micro-mono-caps-label pattern for the
 * per-row brand tag, so a boosted mark built the same way reads as one
 * system rather than a second visual language bolted on. The Klein accent
 * (`--color-primary`) is reused rather than a new "boosted" hue because the
 * spec already uses Klein for "this is special / selected" (the `inset 2px
 * 0 0` accent edge on hover/selection) — boosted campaigns being special is
 * exactly that same meaning, not a distinct status.
 *
 * NOT COLOUR-ONLY: the dot carries colour, but the word "BOOSTED" is the
 * actual signal — legible in greyscale, to a screen reader, and in a
 * colour-blind read. Read `CAMPAIGN_FULFILMENT.BOOSTED` from
 * `lib/plan/boosted-campaigns.ts` (never re-derive "boosted") and pass it
 * straight through as the `boosted` prop.
 *
 * ⚠️ 2026-08-14 — ported into this branch verbatim from
 * `v2/planner-accounts-gate-and-boosted-marks` (not yet merged into this
 * unit's base) so `BoostCampaignPanel` can use the SAME mark rather than
 * inventing a second "Boosted" badge treatment — see that panel's header.
 */
"use client";

import { cn } from "@/lib/utils";

export function BoostedMark({ className }: { readonly className?: string }) {
  return (
    <span
      data-testid="boosted-mark"
      title="Boosted campaign: posted by a Ripple partner"
      className={cn(
        "inline-flex items-center gap-1 rounded-sm border border-[var(--color-primary)] px-1.5 py-0.5 text-micro font-mono uppercase text-[var(--color-primary)]",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="h-[7px] w-[7px] shrink-0 bg-[var(--color-primary)]"
      />
      Boosted
    </span>
  );
}
