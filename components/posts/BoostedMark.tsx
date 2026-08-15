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

/**
 * ⛳ THE CUSTOMER-FACING BENEFIT COPY FOR "BOOSTED" — ONE PLACE, so every
 * screen that offers or prices a boost says the SAME true thing instead of
 * each inventing its own.
 *
 * Owner, verbatim: *"make sure people understand that a boosted campaign
 * allows them to auto-post and auto-warm up when they try to upgrade to a
 * boosted campaign across all the different screens with that"*. A price with
 * no benefit next to it reads as a tax — this exists so the benefit is never
 * missing.
 *
 * ⚠️⚠️ MERGE NOTE (2026-08-15). These two constants are BYTE-IDENTICAL to the
 * ones a sibling branch adds to `lib/plan/boosted-campaigns.ts`, which is the
 * intended long-term home (that module is the policy owner for everything
 * "boosted", and the picker/wizard surfaces import from it). They are declared
 * here ONLY because this branch is cut from a base that does not carry them
 * yet and a component cannot import a symbol that does not exist. WHEN THE TWO
 * BRANCHES MEET: delete the two declarations below and re-point this file's
 * importers at `@/lib/plan/boosted-campaigns`. The strings must not diverge —
 * two descriptions of the same product across three screens is exactly the
 * failure the owner asked us to close.
 *
 * ⚠️ WHY THESE WORDS AND NOT THE OWNER'S LITERAL ONES — both traps have bitten
 * this repo before:
 *   · BOOSTED is a HUMAN partner operation ("warms up… and posts by hand",
 *     lib/plan/boosted-campaigns.ts), never software automation. From the
 *     CUSTOMER's side it is hands-off, which is the honest thing to say;
 *     "automatic"/"a bot" is not, and would misrepresent what they pay for.
 *   · Never say "auto warmup" / "autoWarmup" in a capability claim — that name
 *     belongs to the DELETED in-app warmup product (`lib/posts/warmup-gate.ts`
 *     tombstone, guarded by `__tests__/design/warmup-stays-deleted.test.ts`).
 *     Reusing it re-promises a product that no longer exists.
 *   · No internal vocabulary ("partner rail", "phone farm", "fulfilment").
 *     "The Ripple team" is the established customer-facing term for the same
 *     partner operation (`ADMIN_CONTROLLED_CONNECT_MESSAGE`,
 *     lib/connected-account/admin-connect-policy.ts). Never name the vendor.
 */
export const BOOSTED_BENEFIT_HEADLINE =
  "The Ripple team warms your accounts up and posts for you.";

export const BOOSTED_BENEFIT_POINTS = [
  "Posting is handled for you — nothing to schedule or publish yourself.",
  "Your connected accounts are warmed up before they post.",
] as const;

/**
 * ⛳ THE "THIS IS A DIFFERENT KIND OF SCREEN" STRIP (owner, 2026-08-14: *"when
 * a creator shows boosted it should change the color, or show some kind of
 * effect on the flow or planner slideout"*).
 *
 * The inline {@link BoostedMark} answers "which of these rows is boosted?" at
 * a glance. It does NOT change the character of a screen you are already
 * standing on — a boosted post's slide-out still opened looking like every
 * other slide-out with one extra tag in it, which is what the owner was
 * reacting to. This strip is the louder answer: a 3px Klein edge bled down the
 * side, a Klein-tinted ground, the mark, and the one sentence that says what
 * that means for this post.
 *
 * THREE CHANNELS AGAIN, none of them load-bearing alone: the STRUCTURE (a hard
 * edge + a filled band, which survives greyscale), the WORDS, and the colour
 * last. Radius 0 and a structural edge rather than a shadow — the spec's
 * treatment for a callout, not a new one.
 */
export function BoostedRailNote({ className }: { readonly className?: string }) {
  return (
    <div
      data-testid="boosted-rail-note"
      className={cn(
        "flex flex-wrap items-center gap-x-2 gap-y-1 border-l-[3px] border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] px-3 py-2",
        className,
      )}
    >
      <BoostedMark className="shrink-0" />
      <p className="min-w-0 text-body-sm text-themed">
        {BOOSTED_BENEFIT_HEADLINE}
      </p>
    </div>
  );
}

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
